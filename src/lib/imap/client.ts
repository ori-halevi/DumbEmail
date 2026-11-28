// Thin wrapper around imapflow: build/connect clients and pick mailboxes.
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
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
    // socketTimeout is INACTIVITY: kept high (5 min) so a POOLED connection can sit
    // warm between polls and be reused WITHOUT a fresh LOGIN — re-logins are the
    // expensive op that triggers Gmail's per-IP throttle, so reuse is the whole point
    // of keeping it alive (see pool IDLE_TTL_MS). A genuinely hung OPERATION is caught
    // far sooner by withAccountLock's 150s backstop, so a long socket idle is safe.
    connectionTimeout: 20_000,
    greetingTimeout: 16_000,
    socketTimeout: 300_000,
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
// The set of mailboxes to sync almost never changes (it's the provider's special-use
// folders), but `client.list()` is a real round-trip — measured at 5–10s on EVERY
// sync/search/reconcile when Gmail is throttling the server's IP. Cache the result per
// account so we pay LIST once per TTL, not on every operation. Keyed by account id
// (NOT host) because Gmail's special-use folder PATHS can be localized per account.
const mailboxCache = new Map<string, { paths: string[]; expires: number }>();
const MAILBOX_CACHE_TTL_MS = 10 * 60_000;

export async function pickSyncMailboxes(
  client: ImapFlow,
  host: string,
  accountId?: string,
): Promise<string[]> {
  if (accountId) {
    const hit = mailboxCache.get(accountId);
    if (hit && hit.expires > Date.now()) return hit.paths;
  }
  const paths = await computeSyncMailboxes(client, host);
  // Only cache a non-empty result — an empty list usually means a transient LIST
  // failure (throttled/dropped), and caching it would blank the account for the TTL.
  if (accountId && paths.length) {
    mailboxCache.set(accountId, { paths, expires: Date.now() + MAILBOX_CACHE_TTL_MS });
  }
  return paths;
}

async function computeSyncMailboxes(client: ImapFlow, host: string): Promise<string[]> {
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

/**
 * Mirror an unsent draft into the account's REAL IMAP Drafts mailbox (the fidelity
 * LAW: the draft must exist in the actual account, so it shows in Gmail/Apple Mail
 * and crosses to the user's other devices — not only in our local OPFS copy).
 * Marked `\Draft`, never `\Seen` (it's unsent). To keep the folder to ONE draft per
 * conversation, the previously-mirrored copy (when its coordinates are known) is
 * deleted before the new one is appended. Returns the new UID + mailbox path so the
 * caller can record where it landed (for the next replace, and for delete-on-send).
 * UID is null when the server lacks UIDPLUS (no append UID) — then we simply can't
 * track it for a later replace/delete, and accept a possible stray draft.
 */
export async function saveImapDraft(
  account: AccountRow,
  raw: Buffer,
  date: Date,
  prev: { mailbox: string; uid: number } | null,
): Promise<{ uid: number | null; mailbox: string | null }> {
  const client = await connectForAccount(account);
  try {
    const list = await client.list();
    const drafts =
      list.find((m) => m.specialUse === "\\Drafts")?.path ??
      list.find((m) => /drafts?/i.test(m.path))?.path;
    // No Drafts mailbox is a FAILURE, not a no-op. It used to return as if it
    // had saved, and the client — which checks only `ok` — then deleted the
    // local copy: the person was told their message was kept and it existed
    // nowhere. Providers that do not advertise SPECIAL-USE and name the folder
    // in their own language (Brouillons, Entwürfe, טיוטות) land here.
    if (!drafts) throw new Error("no Drafts mailbox on this account");
    // APPEND first, remove the previous copy second. The other order — which
    // this did — loses BOTH if the append fails: the old draft is already gone
    // from the real mailbox and the new one was never written.
    const res = await client.append(drafts, raw, ["\\Draft"], date);
    const uid = res && typeof res === "object" ? (res.uid ?? null) : null;
    if (prev?.uid && prev.mailbox) await removeImapMessage(client, prev.mailbox, prev.uid);
    return { uid, mailbox: drafts };
  } finally {
    await client.logout().catch(() => {});
  }
}

/** Remove a draft we previously mirrored to IMAP — called once the message is sent
 *  (or the draft is discarded), so a sent conversation leaves no orphan in Drafts. */
export async function deleteImapDraft(
  account: AccountRow,
  mailbox: string,
  uid: number,
): Promise<void> {
  const client = await connectForAccount(account);
  try {
    await removeImapMessage(client, mailbox, uid);
  } finally {
    await client.logout().catch(() => {});
  }
}

/** A parsed draft from the user's real IMAP Drafts mailbox — enough to match it to a
 *  local conversation (threading headers) and restore it into the composer (html/text). */
export interface ImapDraftSummary {
  uid: number;
  mailbox: string;
  inReplyTo: string | null;
  references: string[];
  to: { address: string; name: string | null }[];
  subject: string | null;
  html: string | null;
  text: string | null;
  date: number;
  // True when this is the WHOLE folder (≤ limit) — the caller only reconciles
  // (deletes) local drafts whose IMAP copy vanished when it saw the complete folder.
  complete?: boolean;
}

/**
 * READ-ONLY snapshot of the account's real Drafts mailbox — for syncing drafts the
 * OTHER way: drafts authored in another client (Gmail/Apple Mail) surface in the
 * right DumbEmail chat, and a draft sent/deleted elsewhere can be reconciled away.
 * Never mutates the mailbox. Bounded to the most-recent `limit` messages (drafts
 * folders are small; a huge one just won't be fully reconciled). `complete` reports
 * whether the whole folder fit, so the caller knows a "missing" draft is really gone.
 */
export async function listImapDrafts(
  account: AccountRow,
  limit = 100,
): Promise<{ drafts: ImapDraftSummary[]; complete: boolean }> {
  const client = await connectForAccount(account);
  try {
    const list = await client.list();
    const drafts =
      list.find((m) => m.specialUse === "\\Drafts")?.path ??
      list.find((m) => /drafts?/i.test(m.path))?.path;
    if (!drafts) return { drafts: [], complete: true };
    const out: ImapDraftSummary[] = [];
    const lock = await client.getMailboxLock(drafts);
    let complete = true;
    try {
      const mb = client.mailbox;
      const total = mb && typeof mb === "object" ? mb.exists : 0;
      if (!total) return { drafts: [], complete: true };
      const from = Math.max(1, total - limit + 1);
      complete = from === 1;
      for await (const msg of client.fetch(`${from}:*`, { uid: true, source: true })) {
        if (!msg.source) continue;
        const parsed = await simpleParser(msg.source as Buffer);
        const refs = parsed.references
          ? Array.isArray(parsed.references)
            ? parsed.references
            : [parsed.references]
          : [];
        const to = (parsed.to ? (Array.isArray(parsed.to) ? parsed.to : [parsed.to]) : [])
          .flatMap((a) => a.value ?? [])
          .map((a) => ({ address: a.address ?? "", name: a.name || null }))
          .filter((a) => a.address);
        out.push({
          uid: msg.uid,
          mailbox: drafts,
          inReplyTo: parsed.inReplyTo ?? null,
          references: refs,
          to,
          subject: parsed.subject ?? null,
          html: typeof parsed.html === "string" ? parsed.html : null,
          text: parsed.text ?? null,
          date: parsed.date ? parsed.date.getTime() : Date.now(),
        });
      }
    } finally {
      lock.release();
    }
    return { drafts: out, complete };
  } finally {
    await client.logout().catch(() => {});
  }
}

/** Delete one message by UID within a mailbox, swallowing "already gone" (the draft
 *  may have been sent/edited from another client between our read and this call). */
async function removeImapMessage(client: ImapFlow, mailbox: string, uid: number): Promise<void> {
  try {
    const lock = await client.getMailboxLock(mailbox);
    try {
      await client.messageDelete(String(uid), { uid: true });
    } finally {
      lock.release();
    }
  } catch {
    /* the message was already gone — nothing to clean up */
  }
}
