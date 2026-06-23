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
