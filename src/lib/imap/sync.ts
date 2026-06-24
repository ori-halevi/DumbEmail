// The sync engine: pulls envelopes/bodies from IMAP into the SQLite cache.
// Designed to be incremental — light on login, more on demand. Beyond pulling
// new mail it also reconciles: refreshes read/flag state and drops messages
// that were deleted on the server, so the cache doesn't drift from the mailbox.
import type { ImapFlow, FetchMessageObject, FetchQueryObject } from "imapflow";
import { simpleParser } from "mailparser";
import type { AccountRow, AttachmentMeta, MessageRow } from "../db/types";
import { connectForAccount, pickSyncMailboxes } from "./client";
import { isGmail } from "./providers";
import { classifySender, parseHeaderBlock } from "../mail/classify";
import { parseIcs } from "../mail/ical";
import { withAccountLock } from "./lock";
import {
  counterpartyFor,
  directionFor,
  parseReferences,
  threadKeyFor,
  type Addr,
} from "./threading";
import {
  adoptServerIdentity,
  deleteMailboxMessages,
  deleteMessageById,
  getMessagesInRange,
  getMessagesMissingBody,
  listMailboxUids,
  getPendingSentMessages,
  getMessage,
  getSyncState,
  getThread,
  getThreadByKey,
  getUnseenThreadMessages,
  insertAttachment,
  insertMessageEnvelope,
  setThreadSenderType,
  setContactSenderType,
  markAccountSynced,
  markThreadRead,
  messageIdExists,
  recomputeContact,
  recomputeThread,
  recomputeThreadParticipants,
  setAccountStatus,
  setMessageFlaggedLocal,
  setMessageBody,
  transaction,
  updateMessageFlagsByUid,
  upsertContact,
  upsertSyncState,
  upsertThread,
} from "../db/queries";
import { makeSnippet, normalizeEmail, normalizeSubject } from "../utils";
import { htmlToText } from "../mail/html";

const INITIAL_BATCH = 250; // most-recent messages pulled on first login
const NEW_FETCH_CAP = 500; // safety cap when catching up on new mail
const BACKFILL_WINDOW = 200; // UID window pulled per "load older" request
const RECONCILE_WINDOW = 300; // recent UID window re-checked for flag/expunge changes

// Headers we capture per message: references (threading) plus the signals that
// power classification, one-tap unsubscribe, mailing-list identity and the
// verified-sender badge. On Gmail we also pull X-GM-THRID/X-GM-LABELS.
function envelopeQuery(host: string): FetchQueryObject {
  const query: FetchQueryObject = {
    uid: true,
    envelope: true,
    flags: true,
    internalDate: true,
    bodyStructure: true,
    headers: [
      "references",
      "list-unsubscribe",
      "list-unsubscribe-post",
      "list-id",
      "authentication-results",
      "auto-submitted",
      "precedence",
    ],
  };
  if (isGmail(host)) {
    query.threadId = true; // X-GM-THRID
    query.labels = true; // X-GM-LABELS
  }
  return query;
}

function toAddrs(list: { name?: string; address?: string }[] | undefined): Addr[] {
  return (list ?? []).map((a) => ({
    name: a.name?.trim() || null,
    address: a.address ? a.address.trim() : null,
  }));
}

function structureHasAttachments(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const n = node as { disposition?: string; childNodes?: unknown[] };
  if (n.disposition && n.disposition.toLowerCase() === "attachment") return true;
  if (Array.isArray(n.childNodes)) return n.childNodes.some(structureHasAttachments);
  return false;
}

function refsFromHeaders(headers: Buffer | undefined): string[] {
  if (!headers) return [];
  return parseReferences(headers.toString("utf8"));
}

interface Touched {
  contacts: Set<string>;
  threads: Set<string>;
  inserted: number;
}

/** Convert one fetched envelope into contact/thread/message rows. */
function ingestEnvelope(
  account: AccountRow,
  mailbox: string,
  msg: FetchMessageObject,
  touched: Touched,
): void {
  const env = msg.envelope;
  if (!env) return;

  const from = toAddrs(env.from)[0] ?? null;
  const to = toAddrs(env.to);
  const cc = toAddrs(env.cc);
  const direction = directionFor(from?.address ?? null, account.email);
  const counterparty =
    counterpartyFor({ direction, from, to, cc, accountEmail: account.email }) ??
    from ?? { name: null, address: account.email };

  const contactEmail =
    normalizeEmail(counterparty.address) || normalizeEmail(from?.address) || account.email;
  const references = refsFromHeaders(msg.headers as Buffer | undefined);
  const hdrs = parseHeaderBlock(msg.headers as Buffer | undefined);
  const listUnsubscribe = hdrs.get("list-unsubscribe") ?? null;
  const listId = hdrs.get("list-id") ?? null;
  const authResults = hdrs.get("authentication-results") ?? null;
  const autoSubmitted = hdrs.get("auto-submitted") ?? null;
  const precedence = hdrs.get("precedence") ?? null;
  const gmThrid = msg.threadId ?? null; // X-GM-THRID, when present
  const gmLabels =
    msg.labels && msg.labels.size ? JSON.stringify([...msg.labels]) : null;
  const messageId =
    env.messageId || `<uid-${msg.uid}@${mailbox.replace(/\s+/g, "_")}>`;
  const date = new Date(env.date ?? msg.internalDate ?? 0).getTime();
  const subject = env.subject ?? null;

  const threadKey = threadKeyFor({
    messageId: env.messageId ?? null,
    inReplyTo: env.inReplyTo ?? null,
    references,
    subject,
    counterpartyEmail: contactEmail,
  });

  // A conversation belongs to a single contact (its owner). When the thread
  // already exists (e.g. a reply-all from a different person), keep its owner
  // so message.contact_id always matches thread.contact_id — otherwise the new
  // sender would surface as a "ghost" contact with zero openable threads.
  const existingThread = getThreadByKey(account.id, threadKey);
  const contactId = existingThread
    ? existingThread.contact_id
    : upsertContact(account.id, contactEmail, counterparty.name);
  const threadId = upsertThread(account.id, contactId, threadKey, subject);

  const flags = msg.flags ?? new Set<string>();
  const hasAttachments = structureHasAttachments(msg.bodyStructure);

  // If this is the server's copy of a reply we already mirrored locally (uid 0
  // placeholder), adopt its identity instead of inserting a duplicate. Some
  // providers (Outlook/iCloud/Yahoo) rewrite the Message-ID, which would
  // otherwise defeat the UNIQUE(message_id) dedup and show the reply twice.
  if (direction === "out" && existingThread && !messageIdExists(account.id, messageId)) {
    const pending = getPendingSentMessages(account.id, threadId).filter(
      (m) => normalizeSubject(m.subject) === normalizeSubject(subject),
    );
    if (pending.length >= 1) {
      // Multiple same-subject mirrors are common now (e.g. several reactions in
      // one thread). Adopt the one closest in time to this server copy — but
      // only if it's plausibly the same send, so an unrelated same-subject
      // message from another client isn't swallowed.
      const best = pending.reduce((a, b) =>
        Math.abs(a.date - date) <= Math.abs(b.date - date) ? a : b,
      );
      if (Math.abs(best.date - date) < 10 * 60_000) {
        adoptServerIdentity(best.id, messageId, mailbox, msg.uid, hasAttachments);
        touched.contacts.add(contactId);
        touched.threads.add(threadId);
        return;
      }
    }
  }

  const inserted = insertMessageEnvelope({
    accountId: account.id,
    threadId,
    contactId,
    mailbox,
    imapUid: msg.uid,
    messageId,
    inReplyTo: env.inReplyTo ?? null,
    refs: references.join(" ") || null,
    fromEmail: normalizeEmail(from?.address) || null,
    fromName: from?.name ?? null,
    toJson: JSON.stringify(to),
    ccJson: cc.length ? JSON.stringify(cc) : null,
    subject,
    date,
    direction,
    snippet: null,
    seen: flags.has("\\Seen"),
    flagged: flags.has("\\Flagged"),
    hasAttachments,
    attachmentsJson: null,
    listUnsubscribe,
    listId,
    authResults,
    gmThrid,
    gmLabels,
  });

  // Tag both the conversation and the contact as person / channel / bot from
  // the incoming side. The contact-level tag drives the main-list tabs.
  if (direction === "in") {
    const senderType = classifySender({
      fromEmail: normalizeEmail(from?.address) || null,
      listId,
      listUnsubscribe,
      autoSubmitted,
      precedence,
    });
    setThreadSenderType(threadId, senderType);
    setContactSenderType(contactId, senderType);
  }

  touched.contacts.add(contactId);
  touched.threads.add(threadId);
  if (inserted) touched.inserted++;
}

/**
 * Fetch a UID/sequence range of envelopes and ingest them in one transaction.
 * When `cap` is set, stops after that many messages (next sync continues from
 * the highest UID seen) so an enormous backlog can't run unbounded.
 */
async function fetchRange(
  client: ImapFlow,
  account: AccountRow,
  mailbox: string,
  range: string,
  useUid: boolean,
  touched: Touched,
  cap?: number,
): Promise<{ minUid: number; maxUid: number; count: number; capped: boolean }> {
  const batch: FetchMessageObject[] = [];
  let capped = false;
  const query = envelopeQuery(account.imap_host);
  for await (const msg of client.fetch(range, query, { uid: useUid })) {
    batch.push(msg);
    if (cap && batch.length >= cap) {
      capped = true;
      break;
    }
  }
  let minUid = Infinity;
  let maxUid = 0;
  transaction(() => {
    for (const msg of batch) {
      ingestEnvelope(account, mailbox, msg, touched);
      if (msg.uid < minUid) minUid = msg.uid;
      if (msg.uid > maxUid) maxUid = msg.uid;
    }
  });
  return { minUid: minUid === Infinity ? 0 : minUid, maxUid, count: batch.length, capped };
}

/**
 * Re-check a recent UID window: pull just flags, push read/flag changes into the
 * cache, and delete rows whose UIDs no longer exist on the server (expunged).
 * Runs on incremental syncs only — the initial batch already has fresh flags.
 */
async function reconcileMailbox(
  client: ImapFlow,
  account: AccountRow,
  mailbox: string,
  touched: Touched,
): Promise<void> {
  const state = getSyncState(account.id, mailbox);
  if (!state || state.highest_uid <= 0) return;
  const low = Math.max(1, state.highest_uid - RECONCILE_WINDOW);

  const cached = getMessagesInRange(account.id, mailbox, low);
  if (cached.length === 0) return;
  const byUid = new Map<number, MessageRow>();
  for (const m of cached) byUid.set(m.imap_uid, m);

  const seenUids = new Set<number>();
  const updates: { uid: number; seen: boolean; flagged: boolean }[] = [];
  for await (const msg of client.fetch(`${low}:*`, { uid: true, flags: true }, { uid: true })) {
    const flags = msg.flags ?? new Set<string>();
    seenUids.add(msg.uid);
    updates.push({ uid: msg.uid, seen: flags.has("\\Seen"), flagged: flags.has("\\Flagged") });
  }

  transaction(() => {
    for (const u of updates) {
      if (updateMessageFlagsByUid(account.id, mailbox, u.uid, u.seen, u.flagged)) {
        const row = byUid.get(u.uid);
        if (row) {
          touched.threads.add(row.thread_id);
          touched.contacts.add(row.contact_id);
        }
      }
    }
    for (const m of cached) {
      if (!seenUids.has(m.imap_uid)) {
        deleteMessageById(m.id);
        touched.threads.add(m.thread_id);
        touched.contacts.add(m.contact_id);
      }
    }
  });
}

function recompute(touched: Touched): void {
  transaction(() => {
    for (const t of touched.threads) {
      recomputeThread(t);
      recomputeThreadParticipants(t);
    }
    for (const c of touched.contacts) recomputeContact(c);
  });
}

/**
 * Sync new mail (and run the initial recent-batch on first login).
 * Returns how many new messages were stored.
 */
export async function syncAccount(account: AccountRow): Promise<number> {
  const touched: Touched = { contacts: new Set(), threads: new Set(), inserted: 0 };
  return withAccountLock(account.id, async () => {
    let client: ImapFlow | undefined;
    try {
      client = await connectForAccount(account);
      const mailboxes = await pickSyncMailboxes(client, account.imap_host);

      for (const mailbox of mailboxes) {
        const lock = await client.getMailboxLock(mailbox);
        try {
          const mb = client.mailbox;
          if (!mb || mb.exists === 0) continue;
          const state = getSyncState(account.id, mailbox);

          // UID space changed (or first run) → do an initial recent batch.
          const validityChanged =
            state &&
            state.uid_validity !== null &&
            state.uid_validity !== Number(mb.uidValidity);

          if (!state || validityChanged) {
            // A UIDVALIDITY rollover invalidates every stored UID for this
            // mailbox — drop the stale rows before re-pulling, or later body/
            // flag fetches by UID would hit the wrong messages.
            if (validityChanged) {
              transaction(() => deleteMailboxMessages(account.id, mailbox));
            }
            const start = Math.max(1, mb.exists - INITIAL_BATCH + 1);
            const { minUid, maxUid } = await fetchRange(
              client,
              account,
              mailbox,
              `${start}:${mb.exists}`,
              false,
              touched,
            );
            upsertSyncState({
              accountId: account.id,
              mailbox,
              uidValidity: Number(mb.uidValidity),
              highestUid: maxUid,
              oldestUid: minUid || null,
              fullyBackfilled: start <= 1,
            });
          } else {
            // Fetch everything above what we've already seen, capped so a huge
            // backlog stops after NEW_FETCH_CAP and the next sync continues.
            const from = state.highest_uid + 1;
            const { maxUid } = await fetchRange(
              client,
              account,
              mailbox,
              `${from}:*`,
              true,
              touched,
              NEW_FETCH_CAP,
            );
            upsertSyncState({
              accountId: account.id,
              mailbox,
              uidValidity: Number(mb.uidValidity),
              highestUid: Math.max(maxUid, state.highest_uid),
              oldestUid: state.oldest_uid,
              fullyBackfilled: state.fully_backfilled === 1,
            });
            // Refresh read/flag state and prune expunged messages.
            await reconcileMailbox(client, account, mailbox, touched);
          }
        } finally {
          lock.release();
        }
      }
      recompute(touched);
      markAccountSynced(account.id);
      return touched.inserted;
    } catch (err) {
      setAccountStatus(account.id, "error");
      throw err;
    } finally {
      if (client) await client.logout().catch(() => {});
    }
  });
}

/**
 * Pull an older window of messages (the "load older conversations" action).
 * Returns how many additional messages were stored and whether the mailboxes
 * are now fully backfilled (so the UI can distinguish "empty window, try again"
 * from "truly no more history").
 */
export async function backfillAccount(
  account: AccountRow,
): Promise<{ inserted: number; done: boolean }> {
  const touched: Touched = { contacts: new Set(), threads: new Set(), inserted: 0 };
  return withAccountLock(account.id, async () => {
    let client: ImapFlow | undefined;
    try {
      client = await connectForAccount(account);
      const mailboxes = await pickSyncMailboxes(client, account.imap_host);

      for (const mailbox of mailboxes) {
        const state = getSyncState(account.id, mailbox);
        if (!state || state.fully_backfilled === 1) continue;
        const oldest = state.oldest_uid ?? 1;
        if (oldest <= 1) continue;

        const lock = await client.getMailboxLock(mailbox);
        try {
          const start = Math.max(1, oldest - BACKFILL_WINDOW);
          await fetchRange(client, account, mailbox, `${start}:${oldest - 1}`, true, touched);
          upsertSyncState({
            accountId: account.id,
            mailbox,
            uidValidity: state.uid_validity,
            highestUid: state.highest_uid,
            oldestUid: start,
            fullyBackfilled: start <= 1,
          });
        } finally {
          lock.release();
        }
      }
      recompute(touched);

      // Done only when every syncable mailbox has reached the bottom (UID 1).
      const done = mailboxes.every((mailbox) => {
        const s = getSyncState(account.id, mailbox);
        return !s || s.fully_backfilled === 1 || (s.oldest_uid ?? 1) <= 1;
      });
      return { inserted: touched.inserted, done };
    } finally {
      if (client) await client.logout().catch(() => {});
    }
  });
}

/**
 * Server-side mailbox search: run an IMAP SEARCH across subject/from/to/body for
 * `query`, then ingest the freshest matches not already cached — so messages that
 * were never synced become real, openable rows in the local cache. Paging is
 * free: already-imported UIDs are skipped, so a repeat call pulls the next older
 * batch. `max` bounds how many to import per call; `more` says matches remain.
 */
export async function searchAndImport(
  account: AccountRow,
  query: string,
  max = 40,
): Promise<{ imported: number; more: boolean }> {
  const q = query.trim();
  if (q.length < 2) return { imported: 0, more: false };
  return withAccountLock(account.id, async () => {
    let client: ImapFlow | undefined;
    const touched: Touched = { contacts: new Set(), threads: new Set(), inserted: 0 };
    let imported = 0;
    let more = false;
    try {
      client = await connectForAccount(account);
      const mailboxes = await pickSyncMailboxes(client, account.imap_host);
      for (const mailbox of mailboxes) {
        if (imported >= max) {
          more = true;
          break;
        }
        const lock = await client.getMailboxLock(mailbox);
        try {
          const mb = client.mailbox;
          if (!mb || mb.exists === 0) continue;
          let uids: number[] = [];
          try {
            uids =
              (await client.search(
                { or: [{ subject: q }, { from: q }, { to: q }, { body: q }] },
                { uid: true },
              )) || [];
          } catch {
            // Some servers reject a full-text BODY search — drop it and retry.
            uids =
              (await client.search(
                { or: [{ subject: q }, { from: q }, { to: q }] },
                { uid: true },
              )) || [];
          }
          if (!uids.length) continue;
          const known = new Set(listMailboxUids(account.id, mailbox));
          const fresh = uids.filter((u) => !known.has(u)).sort((a, b) => b - a);
          if (!fresh.length) continue;
          const take = fresh.slice(0, max - imported);
          if (fresh.length > take.length) more = true;
          await fetchRange(client, account, mailbox, take.join(","), true, touched);
          imported += take.length;
        } finally {
          lock.release();
        }
      }
      recompute(touched);
      // Report rows actually inserted (cross-mailbox Message-ID dedup may drop a
      // few fetched ones), while paging above stays keyed off what we fetched.
      return { imported: touched.inserted, more };
    } finally {
      if (client) await client.logout().catch(() => {});
    }
  });
}

/**
 * Toggle a message's star/flag: update the cache immediately and, for a
 * server-backed message, propagate \Flagged to IMAP (best-effort).
 */
export async function setMessageFlag(
  account: AccountRow,
  messageId: string,
  flagged: boolean,
): Promise<void> {
  const msg = getMessage(account.id, messageId);
  if (!msg) throw new Error("הודעה לא נמצאה");
  transaction(() => setMessageFlaggedLocal(account.id, messageId, flagged));

  if (msg.imap_uid > 0) {
    try {
      await withAccountLock(account.id, async () => {
        const client = await connectForAccount(account);
        try {
          const lock = await client.getMailboxLock(msg.mailbox);
          try {
            const uid = String(msg.imap_uid);
            if (flagged) await client.messageFlagsAdd(uid, ["\\Flagged"], { uid: true });
            else await client.messageFlagsRemove(uid, ["\\Flagged"], { uid: true });
          } finally {
            lock.release();
          }
        } finally {
          await client.logout().catch(() => {});
        }
      });
    } catch {
      // Non-fatal: the local flag is already set; the next reconcile may diverge.
    }
  }
}

// Where "delete for me" sends a message: the mailbox's Trash, found by IMAP
// special-use (\Trash) with name-based fallbacks (Gmail's "[Gmail]/Trash", etc).
async function findTrashMailbox(client: ImapFlow): Promise<string | null> {
  const list = await client.list();
  const special = list.find((m) => m.specialUse === "\\Trash")?.path;
  if (special) return special;
  return list.find((m) => /trash|bin|deleted/i.test(m.path))?.path ?? null;
}

/**
 * "Delete for me": remove a message from the user's OWN mailbox. We move it to
 * Trash (recoverable) when the server exposes one, else fall back to a hard
 * \Deleted + expunge. The recipient's copy is untouched — email can't retract a
 * delivered message, so this never pretends to delete it for everyone.
 *
 * The server-side move runs BEFORE we drop the local row (unlike the flag path):
 * if it failed and we'd dropped it anyway, the next reconcile would just re-import
 * the message from the server and it would reappear.
 */
export async function deleteMessage(account: AccountRow, messageId: string): Promise<void> {
  const msg = getMessage(account.id, messageId);
  if (!msg) throw new Error("הודעה לא נמצאה");

  if (msg.imap_uid > 0) {
    await withAccountLock(account.id, async () => {
      const client = await connectForAccount(account);
      try {
        const trash = await findTrashMailbox(client);
        const lock = await client.getMailboxLock(msg.mailbox);
        try {
          const uid = String(msg.imap_uid);
          if (trash && trash !== msg.mailbox) {
            await client.messageMove(uid, trash, { uid: true });
          } else {
            await client.messageDelete(uid, { uid: true });
          }
        } finally {
          lock.release();
        }
      } finally {
        await client.logout().catch(() => {});
      }
    });
  }

  transaction(() => {
    deleteMessageById(msg.id);
    recomputeThread(msg.thread_id);
    recomputeContact(msg.contact_id);
  });
}

/**
 * Open a thread: lazily download any missing bodies, mark its messages read
 * (locally and, best-effort, on the server via \Seen), and refresh aggregates.
 * Returns how many bodies were fetched and whether the body fetch failed.
 */
export async function openThread(
  account: AccountRow,
  threadId: string,
): Promise<{ bodiesFetched: number; bodiesError: boolean }> {
  const missing = getMessagesMissingBody(account.id, threadId);
  const unseen = getUnseenThreadMessages(account.id, threadId);
  let bodiesFetched = 0;
  let bodiesError = false;

  if (missing.length > 0 || unseen.length > 0) {
    try {
      await withAccountLock(account.id, async () => {
        const client = await connectForAccount(account);
        try {
          const mailboxes = new Set<string>();
          for (const m of missing) mailboxes.add(m.mailbox);
          for (const m of unseen) mailboxes.add(m.mailbox);

          for (const mailbox of mailboxes) {
            const lock = await client.getMailboxLock(mailbox);
            try {
              for (const m of missing.filter((x) => x.mailbox === mailbox)) {
                const full = await client.fetchOne(
                  String(m.imap_uid),
                  { source: true },
                  { uid: true },
                );
                if (!full || !full.source) continue;
                const parsed = await simpleParser(full.source);
                const text = parsed.text ?? (parsed.html ? htmlToText(parsed.html) : "");
                const html = typeof parsed.html === "string" ? parsed.html : null;

                // Persist attachment parts: metadata on the message row (for
                // display + cid lookup) and the blob in the attachments table.
                const parts = parsed.attachments ?? [];
                const metas: AttachmentMeta[] = [];
                let calendarJson: string | null = null;
                for (let i = 0; i < parts.length; i++) {
                  const a = parts[i];
                  // A text/calendar part is a meeting invite — parse it into an
                  // RSVP card instead of a downloadable .ics chip.
                  if (
                    (a.contentType ?? "").toLowerCase().startsWith("text/calendar") &&
                    a.content
                  ) {
                    const ics = parseIcs(a.content.toString("utf8"));
                    if (ics?.event) calendarJson = JSON.stringify(ics);
                    continue;
                  }
                  const cid = a.cid ?? (a.contentId ? a.contentId.replace(/[<>]/g, "") : null);
                  const inline =
                    a.contentDisposition === "inline" || a.related === true || !!cid;
                  const size = a.size ?? (a.content ? a.content.length : 0);
                  const contentType = a.contentType ?? "application/octet-stream";
                  metas.push({
                    index: i,
                    filename: a.filename ?? null,
                    contentType,
                    size,
                    inline,
                    contentId: cid,
                  });
                  if (a.content) {
                    insertAttachment({
                      accountId: account.id,
                      messageId: m.id,
                      idx: i,
                      filename: a.filename ?? null,
                      contentType,
                      size,
                      inline,
                      contentId: cid,
                      data: a.content,
                    });
                  }
                }
                const hasAttachments = metas.some((x) => !x.inline);
                setMessageBody(
                  m.id,
                  text || null,
                  html,
                  makeSnippet(text),
                  metas.length ? JSON.stringify(metas) : null,
                  hasAttachments,
                  calendarJson,
                );
                bodiesFetched++;
              }
              const uids = unseen.filter((x) => x.mailbox === mailbox).map((x) => x.imap_uid);
              if (uids.length) {
                await client.messageFlagsAdd(uids, ["\\Seen"], { uid: true }).catch(() => {});
              }
            } finally {
              lock.release();
            }
          }
        } finally {
          await client.logout().catch(() => {});
        }
      });
    } catch {
      // Non-fatal: fall back to cached bodies/snippets. Signal it so the UI can
      // offer a retry instead of leaving bubbles stuck on a "…" placeholder.
      bodiesError = missing.length > 0;
    }
  }

  // Always clear the unread state locally so the badge reflects "read" at once,
  // even when every body was already cached (no connection opened).
  transaction(() => {
    markThreadRead(account.id, threadId);
    recomputeThread(threadId);
    recomputeThreadParticipants(threadId);
    const thread = getThread(account.id, threadId);
    if (thread) recomputeContact(thread.contact_id);
  });

  return { bodiesFetched, bodiesError };
}
