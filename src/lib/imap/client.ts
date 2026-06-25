// Thin wrapper around imapflow: build/connect clients and pick mailboxes.
import { ImapFlow } from "imapflow";
import type { AccountRow } from "../db/types";
import { getImapAuth } from "./auth";
import { env } from "../env";
import { detectImapServer, isGmail } from "./providers";

export interface ImapCreds {
  email: string;
  password?: string;
  accessToken?: string;
  host: string;
  port: number;
  secure: boolean;
}

export function buildClient(creds: ImapCreds): ImapFlow {
  return new ImapFlow({
    host: creds.host,
    port: creds.port,
    secure: creds.secure,
    auth: creds.accessToken
      ? { user: creds.email, accessToken: creds.accessToken }
      : { user: creds.email, pass: creds.password ?? "" },
    logger: false,
    // Bound every phase so a wedged server can't pin the per-account lock
    // indefinitely (which would stall all of that account's sync/send/open work).
    // socketTimeout is INACTIVITY, so it stays comfortably above a slow large
    // fetch while still capping a truly dead connection.
    connectionTimeout: 20_000,
    greetingTimeout: 16_000,
    socketTimeout: 120_000,
    // Validate the server certificate by default. Public providers all have
    // valid certs; skipping validation would expose the app password to MITM.
    // Opt out only for internal/self-signed servers via ALLOW_INSECURE_TLS.
    tls: { rejectUnauthorized: !env.allowInsecureTls },
  });
}

/** Try to log in. Returns null on success, or a human error message on failure. */
export async function verifyCredentials(creds: ImapCreds): Promise<string | null> {
  const client = buildClient(creds);
  try {
    await client.connect();
    await client.logout();
    return null;
  } catch (err: unknown) {
    const e = err as {
      authenticationFailed?: boolean;
      response?: string;
      responseText?: string;
      message?: string;
      code?: string;
    };
    const msg = e?.message ?? String(err);
    const text = `${e?.response ?? ""} ${e?.responseText ?? ""} ${msg}`;
    if (
      e?.authenticationFailed ||
      e?.code === "AUTHENTICATIONFAILED" ||
      /AUTHENTICATIONFAILED|invalid cred|LOGIN failed|command failed|auth/i.test(text)
    ) {
      return "האימייל או ה-App Password שגויים, או שגישת IMAP אינה מאופשרת בחשבון (ב-Gmail צריך App Password).";
    }
    if (e?.code === "ENOTFOUND" || e?.code === "ECONNREFUSED" || e?.code === "ETIMEDOUT") {
      return "לא ניתן להגיע לשרת ה-IMAP. בדוק את כתובת השרת או החיבור לאינטרנט.";
    }
    return `החיבור לשרת ה-IMAP נכשל: ${msg}`;
  } finally {
    // Ensure the socket is gone even on the error path (a half-open connect would
    // otherwise linger until GC) — repeated bad-credential attempts must not leak.
    client.close();
  }
}

export async function connectForAccount(account: AccountRow): Promise<ImapFlow> {
  const auth = getImapAuth(account);
  const client = buildClient({
    email: auth.user,
    password: auth.pass,
    accessToken: auth.accessToken,
    host: account.imap_host,
    port: account.imap_port,
    // 993 → implicit TLS; other ports (e.g. 143) → STARTTLS. Mirrors login.
    secure: account.imap_port === 993,
  });
  await client.connect();
  return client;
}

/**
 * Decide which mailboxes to sync. Gmail exposes "All Mail" (special-use \All)
 * which contains every message in one folder — ideal. Otherwise we sync Inbox +
 * Sent (both sides of a conversation) plus Archive, so mail moved out of the
 * inbox still shows up — matching the completeness Gmail users get.
 */
export async function pickSyncMailboxes(client: ImapFlow, host: string): Promise<string[]> {
  const list = await client.list();
  const bySpecialUse = (use: string) =>
    list.find((m) => m.specialUse === use)?.path;

  if (isGmail(host)) {
    const all = bySpecialUse("\\All") ?? list.find((m) => /all mail/i.test(m.path))?.path;
    if (all) return [all];
  }

  const mailboxes: string[] = [];
  const add = (path: string | undefined) => {
    if (path && !mailboxes.includes(path)) mailboxes.push(path);
  };
  add(list.find((m) => m.path.toUpperCase() === "INBOX")?.path ?? "INBOX");
  add(bySpecialUse("\\Sent") ?? list.find((m) => /sent/i.test(m.path))?.path);
  add(bySpecialUse("\\Archive") ?? list.find((m) => /^archive$|all mail/i.test(m.path))?.path);
  return mailboxes;
}

/**
 * Gmail's SMTP server automatically stores a copy of every submitted message in
 * "All Mail"/Sent, so appending one ourselves would create a duplicate there.
 * Every other provider (generic IMAP hosts, most self-hosted, and several major
 * webmails) does NOT reliably auto-file SMTP submissions, so for those we append
 * the copy ourselves — otherwise sent mail is invisible in the real mailbox.
 */
export function smtpAutoFilesSent(account: AccountRow): boolean {
  return isGmail(account.imap_host);
}

/**
 * Append a just-sent message (raw RFC822) to the account's real Sent mailbox so
 * it exists in the actual account — visible on the user's phone, webmail and any
 * other client — not only in our local mirror. The fidelity LAW: the real mailbox
 * is ground truth. Marked \Seen (the user sent it). Best-effort by contract: the
 * message is ALREADY delivered when this runs, so the caller swallows failures —
 * surfacing one as "send failed" would make the user re-send and double-deliver.
 */
export async function appendToSentMailbox(
  account: AccountRow,
  raw: Buffer,
  date: Date,
): Promise<void> {
  const client = await connectForAccount(account);
  try {
    const list = await client.list();
    const sent =
      list.find((m) => m.specialUse === "\\Sent")?.path ??
      list.find((m) => /sent/i.test(m.path))?.path;
    if (!sent) return; // no Sent mailbox — nothing to do
    await client.append(sent, raw, ["\\Seen"], date);
  } finally {
    await client.logout().catch(() => {});
  }
}
