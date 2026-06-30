import { NextResponse } from "next/server";
import { z } from "zod";
import { detectImapServer } from "@/lib/imap/providers";
import { verifyCredentials } from "@/lib/imap/client";
import { encrypt } from "@/lib/crypto";
import { createAccount, countAccounts, consumePreapproval } from "@/lib/db/queries";
import { addAccountToSession } from "@/lib/auth/session";
import { isAdminEmail, requireApproval, hasConfiguredAdmins } from "@/lib/auth/admin";
import { resolvesToPublicOnly } from "@/lib/security/ssrf";
import { consume } from "@/lib/security/rate-limit";
import { accountDTO } from "@/lib/api/serialize";
import { ZERO_STATE_PLACEHOLDER } from "@/lib/imap/relay-creds";
import { AppError } from "@/lib/errors/contract";
import { withRoute, parseBody } from "@/lib/errors/server";

export const runtime = "nodejs";

// Per-EMAIL brute-force throttle, complementing the middleware's per-IP budget.
// The IP limiter can't tell "10 tries at one account" from "10 accounts once
// each" and is shared across a NAT; this caps guesses against a SINGLE account
// regardless of the source IP. Each attempt opens a real upstream IMAP login, so
// the budget is tight.
const EMAIL_LOGIN_RULE = { limit: 8, windowMs: 15 * 60_000 }; // 8 / 15 min / email

// A manual IMAP host may only use the standard IMAP ports. Without this an
// unauthenticated caller could drive the server to connect to ANY host:port and
// learn reachability from the error — a pre-auth internal port-scanner.
const ALLOWED_IMAP_PORTS = new Set([143, 993]);

const schema = z.object({
  email: z.string().email("כתובת אימייל לא תקינה"),
  password: z.string().min(1, "נדרש App Password"),
  imapHost: z.string().min(1).max(253).optional(),
  imapPort: z.coerce.number().int().positive().optional(),
});

export const POST = withRoute(async (req: Request) => {
  const input = await parseBody(req, schema);
  const { email, password } = input;
  // Throttle repeated attempts against this specific account (case-insensitive).
  const emailKey = `login:${email.trim().toLowerCase()}`;
  const gate = consume(emailKey, EMAIL_LOGIN_RULE);
  if (!gate.ok) {
    throw new AppError("RATE_LIMITED", {
      message: "יותר מדי ניסיונות התחברות לחשבון זה. נסו שוב מאוחר יותר.",
      retryAfterSec: gate.retryAfterSec,
    });
  }
  // For a manual host, infer the TLS mode from the port: 993 is implicit TLS,
  // 143 speaks STARTTLS — forcing secure:true there would make a 143 server fail.
  const manualPort = input.imapPort ?? 993;
  if (input.imapHost) {
    // SSRF guard: a manual host is attacker-supplied and unauthenticated. Bound
    // the port to the real IMAP ports and refuse any host that resolves to a
    // private/internal address. One generic message so reachability can't be
    // probed via distinct errors.
    if (!ALLOWED_IMAP_PORTS.has(manualPort) || !(await resolvesToPublicOnly(input.imapHost))) {
      throw new AppError("VALIDATION", {
        message: "שרת ה-IMAP אינו נתמך. השתמשו ב-host ציבורי ובפורט 143 או 993.",
      });
    }
  }
  const server = input.imapHost
    ? { host: input.imapHost, port: manualPort, secure: manualPort === 993 }
    : detectImapServer(email);

  const loginError = await verifyCredentials({
    email,
    password,
    host: server.host,
    port: server.port,
    secure: server.secure,
  });
  if (loginError) {
    // `loginError` is the provider's already-user-safe reason (bad app password,
    // host unreachable). Surface it as AUTH_INVALID so the client classifies it.
    throw new AppError("AUTH_INVALID", { message: loginError });
  }

  // New accounts on a public URL start 'pending' until the operator approves
  // them in /admin. The operator's own admin email is auto-approved so they can
  // always reach the panel. Existing accounts keep whatever status they have.
  let initialStatus: "pending" | "active" =
    requireApproval() && !isAdminEmail(email) ? "pending" : "active";
  // The operator can pre-clear an email in /admin before the person ever signs up.
  // A match admits this first login straight to 'active' and spends the entry, so
  // it's a one-time grant (a later re-creation isn't silently pre-approved).
  if (initialStatus === "pending" && consumePreapproval(email)) {
    initialStatus = "active";
  }
  // Bootstrap safety net: if approval is required but NO admin email was
  // configured, the very first account would be stuck 'pending' with no one able
  // to approve it (and /admin unreachable) — a permanently bricked instance. Let
  // the first login in, and warn loudly so the operator sets ADMIN_EMAILS.
  if (initialStatus === "pending" && !hasConfiguredAdmins() && countAccounts() === 0) {
    initialStatus = "active";
    console.warn(
      "[auth] REQUIRE_APPROVAL is on but ADMIN_EMAILS is empty — admitting the FIRST account so the instance isn't locked out. Set ADMIN_EMAILS to approve further users via /admin.",
    );
  }
  // We verified the password against IMAP above, but we NEVER persist it: the
  // browser keeps the real credentials and ships them to the relay per request.
  // The server stores only a constant, non-secret placeholder, so it holds no
  // usable credential at rest — the load-bearing privacy guarantee.
  const account = createAccount({
    email: email.toLowerCase(),
    displayName: null,
    imapHost: server.host,
    imapPort: server.port,
    appPasswordEnc: encrypt(ZERO_STATE_PLACEHOLDER),
    status: initialStatus,
  });
  // Adds this account to the session and makes it active. On a first login this
  // is simply a one-account session; logging in again from the profile menu's
  // "add account" grows the set without dropping the others.
  await addAccountToSession(account);
  return NextResponse.json({ ok: true, account: accountDTO(account) });
});
