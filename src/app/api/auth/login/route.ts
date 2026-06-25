import { NextResponse } from "next/server";
import { z } from "zod";
import { detectImapServer } from "@/lib/imap/providers";
import { verifyCredentials } from "@/lib/imap/client";
import { encrypt } from "@/lib/crypto";
import { createAccount, countAccounts } from "@/lib/db/queries";
import { addAccountToSession } from "@/lib/auth/session";
import { isAdminEmail, requireApproval, hasConfiguredAdmins } from "@/lib/auth/admin";
import { resolvesToPublicOnly } from "@/lib/security/ssrf";
import { consume } from "@/lib/security/rate-limit";
import { accountDTO } from "@/lib/api/serialize";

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

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "קלט לא תקין" },
      { status: 400 },
    );
  }
  const { email, password } = parsed.data;
  // Throttle repeated attempts against this specific account (case-insensitive).
  const emailKey = `login:${email.trim().toLowerCase()}`;
  const gate = consume(emailKey, EMAIL_LOGIN_RULE);
  if (!gate.ok) {
    const res = NextResponse.json(
      { error: "יותר מדי ניסיונות התחברות לחשבון זה. נסו שוב מאוחר יותר." },
      { status: 429 },
    );
    res.headers.set("Retry-After", String(gate.retryAfterSec));
    return res;
  }
  // For a manual host, infer the TLS mode from the port: 993 is implicit TLS,
  // 143 speaks STARTTLS — forcing secure:true there would make a 143 server fail.
  const manualPort = parsed.data.imapPort ?? 993;
  if (parsed.data.imapHost) {
    // SSRF guard: a manual host is attacker-supplied and unauthenticated. Bound
    // the port to the real IMAP ports and refuse any host that resolves to a
    // private/internal address. One generic message so reachability can't be
    // probed via distinct errors.
    if (!ALLOWED_IMAP_PORTS.has(manualPort) || !(await resolvesToPublicOnly(parsed.data.imapHost))) {
      return NextResponse.json(
        { error: "שרת ה-IMAP אינו נתמך. השתמשו ב-host ציבורי ובפורט 143 או 993." },
        { status: 400 },
      );
    }
  }
  const server = parsed.data.imapHost
    ? { host: parsed.data.imapHost, port: manualPort, secure: manualPort === 993 }
    : detectImapServer(email);

  const loginError = await verifyCredentials({
    email,
    password,
    host: server.host,
    port: server.port,
    secure: server.secure,
  });
  if (loginError) {
    return NextResponse.json({ error: loginError }, { status: 401 });
  }

  // New accounts on a public URL start 'pending' until the operator approves
  // them in /admin. The operator's own admin email is auto-approved so they can
  // always reach the panel. Existing accounts keep whatever status they have.
  let initialStatus: "pending" | "active" =
    requireApproval() && !isAdminEmail(email) ? "pending" : "active";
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
  const account = createAccount({
    email: email.toLowerCase(),
    displayName: null,
    imapHost: server.host,
    imapPort: server.port,
    appPasswordEnc: encrypt(password),
    status: initialStatus,
  });
  // Adds this account to the session and makes it active. On a first login this
  // is simply a one-account session; logging in again from the profile menu's
  // "add account" grows the set without dropping the others.
  await addAccountToSession(account);
  return NextResponse.json({ ok: true, account: accountDTO(account) });
}
