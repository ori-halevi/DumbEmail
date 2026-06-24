import { NextResponse } from "next/server";
import { z } from "zod";
import { detectImapServer } from "@/lib/imap/providers";
import { verifyCredentials } from "@/lib/imap/client";
import { encrypt } from "@/lib/crypto";
import { createAccount } from "@/lib/db/queries";
import { addAccountToSession } from "@/lib/auth/session";
import { isAdminEmail, requireApproval } from "@/lib/auth/admin";
import { accountDTO } from "@/lib/api/serialize";

export const runtime = "nodejs";

const schema = z.object({
  email: z.string().email("כתובת אימייל לא תקינה"),
  password: z.string().min(1, "נדרש App Password"),
  imapHost: z.string().min(1).optional(),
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
  // For a manual host, infer the TLS mode from the port: 993 is implicit TLS,
  // 143 (or anything else) speaks STARTTLS — forcing secure:true there would
  // make every non-993 custom server fail to connect.
  const manualPort = parsed.data.imapPort ?? 993;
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
  const initialStatus =
    requireApproval() && !isAdminEmail(email) ? "pending" : "active";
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
