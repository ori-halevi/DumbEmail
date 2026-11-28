// Local-first data source: serve production screens from the browser's OPFS DB
// (synced through the stateless relay) instead of the server API. Gated by a flag
// (localStorage "zeroState" = "1"); each entry point returns null/falls back so
// the existing server path stays the default and nothing breaks when OFF.
//
// NOTE: the server's contactDTO lives in serialize.ts, which transitively imports
// better-sqlite3 — not importable in the browser — so the small mapping is
// replicated here (mirrors contactDTO in lib/api/serialize.ts).
"use client";

import type {
  AddressDTO,
  ContactDTO,
  GroupThreadDTO,
  MediaItemDTO,
  MessageDTO,
  SearchResultDTO,
  SharedLinkDTO,
  ThreadDTO,
} from "../api/dto";
import { displayNameFor, makeSnippet } from "../utils";
import { CONTACT_AGGREGATE_SET, THREAD_AGGREGATE_SET } from "../db/aggregate-sql";
import { parseListUnsubscribe } from "../mail/inspect";
import { clientAll, clientExec, clientUpsert, clientBatch } from "./db/client-db";
import { emitUnreadChanged } from "./unread-events";
import {
  getContactsLocal,
  getContactLocal,
  getGroupsLocal,
  getThreadsForContactLocal,
  getThreadRowLocal,
  getThreadStateLocal,
  getContactStateLocal,
  getMessagesForThreadLocal,
  searchMessagesLocal,
  listFlaggedLocal,
  getGroupsInCommonLocal,
  getContactLinksLocal,
  getThreadLinksLocal,
  getActiveAccountId,
  type ContactListRowLocal,
  type GroupThreadRowLocal,
  type ThreadRowLocal,
  type SearchRowLocal,
} from "./db/reads";
import { runClientSync } from "./sync";
import {
  recordContactState,
  recordDeletedMessages,
  recordThreadState,
} from "./state-sync";
import type { StateValue } from "../state-sync/model";
import { relayPost, relayPostForm } from "./relay";
import {
  cancelConversationNotification,
  conversationIdentity,
} from "./notification-cancel";
import { fetchAttachmentBlob } from "./attachments";

function cleanAlias(name: unknown): string | null {
  const s = typeof name === "string" ? name.trim() : "";
  return s || null;
}

/** Strip composer HTML to plain text (block tags → newlines), for the draft's text
 *  MIME part and the list-label preview. Not a sanitizer — just a readable projection. */
function stripDraftHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A short plain-text glimpse of an unsent draft (composer HTML) for the "Draft:"
 *  list label. Reuses makeSnippet (which collapses whitespace and trims any quoted
 *  reply block, so a reply-draft preview shows the new text). */
function draftPreviewText(html: unknown): string | null {
  if (typeof html !== "string" || !html) return null;
  return makeSnippet(stripDraftHtml(html), 80) || null;
}

// Mirrors contactDTO() in lib/api/serialize.ts.
function toContactDTO(c: ContactListRowLocal): ContactDTO {
  return {
    id: c.id,
    email: c.email,
    name: displayNameFor(c.name, c.email),
    customName: cleanAlias(c.custom_name),
    avatarColor: (c.avatar_color as string) ?? "#4363d8",
    lastMessageAt: c.last_message_at,
    lastSnippet: c.last_snippet,
    messageCount: c.message_count,
    threadCount: Number(c.thread_count ?? 0),
    unreadCount: c.unread_count,
    senderType: ((c.sender_type as "person" | "channel" | "bot" | null) ?? "person"),
    pinned: c.pinned === 1,
    muted: (c.muted as number) === 1,
    archived: (c.archived as number) === 1,
    snoozedUntil: (c.snoozed_until as number | null) ?? null,
    draftPreview: draftPreviewText(c.draft_html),
    canUnsubscribe: (c.has_unsubscribe as number) === 1,
    unsubscribedAt: (c.unsubscribed_at as number | null) ?? null,
    hasDirect: (c.has_direct as number) !== 0,
    inInbox: (c.in_inbox as number) !== 0,
  };
}

/** Per-thread composer draft, stored locally (OPFS) in zero-state. `replyToMessageId`
 *  is the LOCAL convenience copy of the reply target (see the migrations note) — it
 *  keeps the "reply" reference across navigation without an IMAP round-trip per edit. */
export async function getDraftLocal(
  threadId: string,
): Promise<{ html: string | null; replyToMessageId: string | null }> {
  const accountId = await currentAccountId();
  if (!accountId) return { html: null, replyToMessageId: null };
  const rows = await clientAll<{ html: string; reply_to_message_id: string | null }>(
    `SELECT html, reply_to_message_id FROM drafts WHERE account_id = ? AND thread_id = ?`,
    [accountId, threadId],
  );
  return { html: rows[0]?.html ?? null, replyToMessageId: rows[0]?.reply_to_message_id ?? null };
}
export async function saveDraftLocal(
  threadId: string,
  html: string,
  replyToMessageId: string | null = null,
): Promise<void> {
  const accountId = await currentAccountId();
  if (!accountId) return;
  // reply_to_message_id is set every autosave (NULL clears it) so it always tracks the
  // composer's current reply target; the upsert touches only these columns (ON CONFLICT
  // DO UPDATE excluded), leaving any mailbox/imap_uid coordinates intact.
  await clientUpsert("drafts", [
    {
      account_id: accountId,
      thread_id: threadId,
      html,
      updated_at: Date.now(),
      reply_to_message_id: replyToMessageId,
    },
  ]);
}
export async function deleteDraftLocal(threadId: string): Promise<void> {
  const accountId = await currentAccountId();
  if (!accountId) return;
  // If this draft was mirrored to the real IMAP Drafts mailbox, remove that copy too
  // (best-effort) BEFORE we drop the local row that holds its coordinates — so a sent
  // or discarded conversation leaves no orphan draft visible in Gmail/Apple Mail.
  const rows = await clientAll<{ mailbox: string | null; imap_uid: number | null }>(
    `SELECT mailbox, imap_uid FROM drafts WHERE account_id = ? AND thread_id = ?`,
    [accountId, threadId],
  );
  const c = rows[0];
  if (c?.mailbox && c.imap_uid) {
    // Quiet best-effort (the api wrapper already suppresses error toasts); a failed
    // IMAP delete must never block dropping the local draft row.
    await relayPost("/api/sync/relay-draft", {
      kind: "delete",
      mailbox: c.mailbox,
      uid: c.imap_uid,
    }).catch(() => {});
  }
  await clientExec(`DELETE FROM drafts WHERE account_id = ? AND thread_id = ?`, [accountId, threadId]);
}

/** Mirror a thread's local draft into the user's REAL IMAP Drafts mailbox (fidelity:
 *  the draft then exists in the actual account — visible in other mail clients, synced
 *  to other devices). Best-effort and quiet: a failure leaves the instant OPFS draft
 *  untouched. Records where the draft landed so the next mirror REPLACES it (one draft
 *  per conversation) and a later send can delete it. No-op for an empty draft / no
 *  account / a draft chat with no real thread yet. */
export async function promoteDraftLocalFirst(
  threadId: string,
  replyToMessageId: string | null = null,
): Promise<void> {
  const accountId = await currentAccountId();
  if (!accountId) return;
  const rows = await clientAll<{ html: string; mailbox: string | null; imap_uid: number | null }>(
    `SELECT html, mailbox, imap_uid FROM drafts WHERE account_id = ? AND thread_id = ?`,
    [accountId, threadId],
  );
  const d = rows[0];
  if (!d?.html || !stripDraftHtml(d.html)) return; // nothing worth mirroring
  const thread = await getThreadRowLocal(accountId, threadId);
  if (!thread) return; // a synthetic "new" draft chat has no real thread to key on
  const contactId = thread.contact_id;
  const contact = await getContactLocal(accountId, contactId);
  const messages = await getMessagesForThreadLocal(accountId, threadId);
  const threadState = await getThreadStateLocal(accountId, threadId);
  const prev = d.mailbox && d.imap_uid ? { mailbox: d.mailbox, uid: d.imap_uid } : null;
  // Quiet best-effort — the api wrapper already suppresses error toasts.
  const resp = await relayPost<{ ok: true; uid: number | null; mailbox: string | null }>(
    "/api/sync/relay-draft",
    {
      kind: "save",
      threadId,
      contactId,
      body: stripDraftHtml(d.html),
      bodyHtml: d.html,
      replyToMessageId,
      prev,
      contact: contact ?? null,
      thread,
      threadState: threadState ?? null,
      messages,
    },
  );
  if (resp?.ok && resp.uid && resp.mailbox) {
    // Record the new coordinates (html untouched — the upsert sets only these cols).
    await clientUpsert("drafts", [
      { account_id: accountId, thread_id: threadId, mailbox: resp.mailbox, imap_uid: resp.uid },
    ]);
  }
}

/** Explicit "save as draft" — the deliberate, user-initiated mirror of the composer
 *  into the REAL IMAP Drafts mailbox (this REPLACES the old auto-on-hide mirror; casual
 *  in-progress typing now stays purely local until the user saves). Appends a NEW saved
 *  draft, or REPLACES the one the composer was editing (its prev coords ride on the local
 *  `drafts` row — set when the composer was loaded from a card), so editing a draft
 *  doesn't spawn a duplicate. Then drops the LOCAL composer row while KEEPING the IMAP
 *  copy, so the composer clears and the saved draft re-surfaces as a card via the Drafts
 *  snapshot. NOT best-effort: a failed mirror THROWS so the caller keeps the composer
 *  text rather than losing it. */
export async function saveAsDraftLocalFirst(
  threadId: string,
  html: string,
  // The message this draft replies to (In-Reply-To). Persisted in the IMAP draft's
  // header — the fidelity-correct store, recoverable by any client (see adopt). Null
  // = not replying to a specific message; saveDraft then threads it to the last one.
  replyToMessageId: string | null = null,
): Promise<void> {
  const accountId = await currentAccountId();
  if (!accountId) throw new Error("no active account");
  if (!stripDraftHtml(html)) return; // empty — nothing to save
  const thread = await getThreadRowLocal(accountId, threadId);
  if (!thread) throw new Error("thread not found");
  // Persist to the composer row first, so the mirror reads the latest text + any prev
  // IMAP coords (present when the composer was loaded from a card — then this REPLACES
  // that draft instead of spawning a duplicate).
  await clientUpsert("drafts", [
    { account_id: accountId, thread_id: threadId, html, updated_at: Date.now() },
  ]);
  const rows = await clientAll<{ mailbox: string | null; imap_uid: number | null }>(
    `SELECT mailbox, imap_uid FROM drafts WHERE account_id = ? AND thread_id = ?`,
    [accountId, threadId],
  );
  const d = rows[0];
  const contactId = thread.contact_id;
  const contact = await getContactLocal(accountId, contactId);
  const messages = await getMessagesForThreadLocal(accountId, threadId);
  const threadState = await getThreadStateLocal(accountId, threadId);
  const prev = d?.mailbox && d.imap_uid ? { mailbox: d.mailbox, uid: d.imap_uid } : null;
  const resp = await relayPost<{ ok: true; uid: number | null; mailbox: string | null }>(
    "/api/sync/relay-draft",
    {
      kind: "save",
      threadId,
      contactId,
      body: stripDraftHtml(html),
      bodyHtml: html,
      replyToMessageId,
      prev,
      contact: contact ?? null,
      thread,
      threadState: threadState ?? null,
      messages,
    },
  );
  if (!resp?.ok) throw new Error("draft mirror failed");
  // Clear the composer row — but KEEP the IMAP copy just written (it's now a card).
  await clientExec(`DELETE FROM drafts WHERE account_id = ? AND thread_id = ?`, [accountId, threadId]);
  // A replace changed the prev draft's uid; drop its stale snapshot entry so a
  // throttled re-list doesn't show a ghost (the caller force-refreshes to repopulate).
  if (prev && draftsSnapshot) {
    draftsSnapshot = {
      at: draftsSnapshot.at,
      drafts: draftsSnapshot.drafts.filter((x) => !(x.mailbox === prev.mailbox && x.uid === prev.uid)),
    };
  }
}

/** Minimal text→HTML for an ingested text-only draft (escape + line breaks), so it
 *  restores into the composer readably. Not a sanitizer (the relay already sanitized). */
function draftTextToHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r\n|\r|\n/g, "<br>");
}

/** Resolve which local thread an IMAP draft belongs to, from its threading headers
 *  (In-Reply-To / References → a known message-id → that message's thread). Returns
 *  null for a draft that references nothing we hold (e.g. a brand-new-conversation
 *  draft) — those are left for a later phase, never mis-filed. */
async function matchThreadByMessageIds(
  accountId: string,
  ids: string[],
): Promise<string | null> {
  // Normalize like the server's normMid (strip <>, trim, lowercase) on BOTH sides:
  // the stored message_id keeps angle brackets + original case, while a draft's
  // In-Reply-To/References (from another client) may differ — an exact match would miss.
  const norm = (s: string) => s.replace(/[<>]/g, "").trim().toLowerCase();
  const uniq = [...new Set(ids.map(norm).filter(Boolean))].slice(0, 50);
  if (!uniq.length) return null;
  const placeholders = uniq.map(() => "?").join(",");
  const rows = await clientAll<{ thread_id: string }>(
    `SELECT thread_id FROM messages
      WHERE account_id = ?
        AND lower(replace(replace(message_id, '<', ''), '>', '')) IN (${placeholders})
      LIMIT 1`,
    [accountId, ...uniq],
  );
  return rows[0]?.thread_id ?? null;
}

interface ImapDraftSummaryDTO {
  uid: number;
  mailbox: string;
  inReplyTo: string | null;
  references: string[];
  to: { address: string; name: string | null }[];
  subject: string | null;
  html: string | null;
  text: string | null;
  date: number;
}

// Don't hammer the real Drafts mailbox: at most one ingest per this interval (the
// inbound direction is a convenience, not the hot path). `force` (manual refresh)
// bypasses it. Module-scoped so it survives across the screens' frequent sync polls.
let lastDraftIngestAt = 0;
const DRAFT_INGEST_MIN_INTERVAL_MS = 10 * 60_000;

// The last relay-draft "list" snapshot, shared between the ingest and the draft
// SHELF (below) — so opening a chat reads from here instead of costing its own
// IMAP round-trip. Refreshed whenever ingestImapDraftsLocalFirst actually runs.
let draftsSnapshot: { drafts: ImapDraftSummaryDTO[]; at: number } | null = null;

/**
 * Pull the OTHER direction of drafts: read the real IMAP Drafts mailbox (read-only)
 * and (1) surface drafts authored in another client into the matching DumbEmail chat,
 * and (2) reconcile — clear a local draft whose IMAP copy was sent/deleted elsewhere.
 * NEVER overwrites a draft that already exists locally (the device's own in-progress
 * text wins), and never mutates the mailbox. Best-effort and quiet.
 */
export async function ingestImapDraftsLocalFirst(force = false): Promise<void> {
  if (!force && Date.now() - lastDraftIngestAt < DRAFT_INGEST_MIN_INTERVAL_MS) return;
  const accountId = await currentAccountId();
  if (!accountId) return;
  lastDraftIngestAt = Date.now();
  const resp = await relayPost<{
    ok: true;
    complete: boolean;
    drafts: ImapDraftSummaryDTO[];
  }>("/api/sync/relay-draft", { kind: "list" });
  if (!resp?.ok) return;
  const imapDrafts = resp.drafts ?? [];
  draftsSnapshot = { drafts: imapDrafts, at: Date.now() };

  // (1) Reconcile — only when we saw the WHOLE folder, so a draft beyond the fetch
  //     cap is never mistaken for "deleted". A local draft with IMAP coordinates no
  //     longer present in the folder was sent/discarded elsewhere → drop it locally.
  if (resp.complete) {
    const live = new Set(imapDrafts.map((d) => `${d.mailbox}:${d.uid}`));
    // Leave very-recently-edited drafts alone: their IMAP copy may have been appended
    // AFTER this (throttled) snapshot was taken, so "missing from the list" wouldn't
    // mean "sent elsewhere". Only reconcile drafts that have been settled for a while.
    const settledBefore = Date.now() - 2 * 60_000;
    const coorded = await clientAll<{ thread_id: string; mailbox: string; imap_uid: number }>(
      `SELECT thread_id, mailbox, imap_uid FROM drafts
        WHERE account_id = ? AND imap_uid IS NOT NULL AND mailbox IS NOT NULL
          AND updated_at < ?`,
      [accountId, settledBefore],
    );
    for (const l of coorded) {
      if (!live.has(`${l.mailbox}:${l.imap_uid}`)) {
        await clientExec(`DELETE FROM drafts WHERE account_id = ? AND thread_id = ?`, [
          accountId,
          l.thread_id,
        ]);
      }
    }
  }

  // (2) NO auto-adopt into the composer. In the multi-draft model EVERY draft — a
  //     reply-draft OR one authored in another client (Gmail) — surfaces as a CARD via
  //     getShelfDraftsLocalFirst (which reads the snapshot directly), and the whole
  //     mailbox's drafts show in the Drafts space. The old adopt step pulled a draft
  //     into the SINGLE composer `drafts` row, which — right after "save as draft"
  //     (that row is momentarily empty) — re-absorbed the just-saved draft, so its card
  //     vanished and a thread could never hold more than one draft. The composer's
  //     `drafts` row is now ONLY the user's own in-progress typing (autosave) or a card
  //     they tapped to edit — the ingest never injects into it.
}

// ── Draft SHELF: email allows SEVERAL drafts in one conversation ─────────────
// The composer is a single slot (Telegram-native), so the extra IMAP drafts of a
// thread surface as a chip above it; picking one swaps it into the composer while
// the current draft survives in the real mailbox.

/** One shelf entry — an IMAP draft of this thread OTHER than the composer's own. */
export interface ShelfDraftDTO {
  uid: number;
  mailbox: string;
  html: string; // composer-ready (relay-sanitized; text-only drafts converted)
  preview: string;
  date: number;
  // The message this draft replies to (In-Reply-To, falling back to the last
  // References entry) — the reply target, straight from the draft's own headers, so
  // adopting it back restores the "reply" reference. Null for a non-reply draft.
  replyToMessageId: string | null;
}

/** Every IMAP draft that belongs to this thread EXCEPT the one the composer holds
 *  (matched by the local row's recorded mailbox+uid). Reads the throttled Drafts
 *  snapshot — no extra IMAP round-trip per chat open; `force` refetches now
 *  (user-initiated, right after a swap, so the list shows fresh coordinates). */
export async function getShelfDraftsLocalFirst(
  threadId: string,
  force = false,
): Promise<ShelfDraftDTO[]> {
  const accountId = await currentAccountId();
  if (!accountId) return [];
  // A failed refresh (offline / relay error) still serves the last snapshot.
  await ingestImapDraftsLocalFirst(force).catch(() => {});
  const snapshot = draftsSnapshot;
  if (!snapshot?.drafts.length) return [];
  const rows = await clientAll<{ mailbox: string | null; imap_uid: number | null }>(
    `SELECT mailbox, imap_uid FROM drafts WHERE account_id = ? AND thread_id = ?`,
    [accountId, threadId],
  );
  const active = rows[0];
  const out: ShelfDraftDTO[] = [];
  for (const d of snapshot.drafts) {
    if (active && active.mailbox === d.mailbox && active.imap_uid === d.uid) continue;
    const ids = [...d.references, ...(d.inReplyTo ? [d.inReplyTo] : [])];
    if (!ids.length) continue;
    if ((await matchThreadByMessageIds(accountId, ids)) !== threadId) continue;
    const html = d.html?.trim() || (d.text ? draftTextToHtml(d.text) : "");
    if (!html.trim()) continue;
    out.push({
      uid: d.uid,
      mailbox: d.mailbox,
      html,
      preview: draftPreviewText(html) ?? "",
      date: d.date,
      // In-Reply-To is the immediate parent; some clients set only References, so
      // fall back to its last entry (the nearest ancestor).
      replyToMessageId: d.inReplyTo ?? d.references[d.references.length - 1] ?? null,
    });
  }
  out.sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
  return out;
}

// ── Drafts SPACE: every draft in the real mailbox, chat-native ───────────────
// The dedicated "טיוטות" surface lists ALL of the account's IMAP drafts — both
// reply-drafts (which belong to an existing conversation) AND new-conversation
// drafts (the ones that would BE the first message of a chat that doesn't exist
// yet). It reads the same throttled Drafts snapshot the shelf uses, so it costs
// no extra IMAP round-trip.

/** One entry in the Drafts space. A `threadId`+`contactId` present ⇒ a reply-draft
 *  of an existing conversation (tap → open that chat, where its card lives). Absent ⇒
 *  a NEW-conversation draft (tap → compose to `to`, prefilled). */
export interface DraftsSpaceEntry {
  uid: number;
  mailbox: string;
  subject: string | null;
  preview: string;
  bodyText: string; // full plain text, for prefilling a new-conversation composer
  date: number;
  to: { address: string; name: string | null }[];
  threadId: string | null;
  contactId: string | null;
}

/** Every draft in the real IMAP Drafts mailbox, tagged reply-vs-new, newest first.
 *  `force` refetches the snapshot now (else served from the throttled cache). */
export async function getDraftsSpaceLocalFirst(force = false): Promise<DraftsSpaceEntry[]> {
  const accountId = await currentAccountId();
  if (!accountId) return [];
  await ingestImapDraftsLocalFirst(force).catch(() => {});
  const snapshot = draftsSnapshot;
  if (!snapshot?.drafts.length) return [];
  const out: DraftsSpaceEntry[] = [];
  for (const d of snapshot.drafts) {
    const ids = [...d.references, ...(d.inReplyTo ? [d.inReplyTo] : [])];
    const threadId = ids.length ? await matchThreadByMessageIds(accountId, ids) : null;
    let contactId: string | null = null;
    if (threadId) {
      const rows = await clientAll<{ contact_id: string }>(
        `SELECT contact_id FROM threads WHERE account_id = ? AND id = ? LIMIT 1`,
        [accountId, threadId],
      );
      contactId = rows[0]?.contact_id ?? null;
    }
    const html = d.html?.trim() || (d.text ? draftTextToHtml(d.text) : "");
    const bodyText = stripDraftHtml(html);
    // Skip a truly empty draft (no text and no recipients) — nothing to show or act on.
    if (!bodyText && !d.to.length && !d.subject) continue;
    out.push({
      uid: d.uid,
      mailbox: d.mailbox,
      subject: d.subject,
      preview: draftPreviewText(html) ?? "",
      bodyText,
      date: d.date,
      to: d.to,
      // Only a reply-draft with BOTH coordinates navigates; otherwise it's composed
      // as a new conversation (a matched thread we can't resolve an owner for is rare).
      threadId: threadId && contactId ? threadId : null,
      contactId: threadId && contactId ? contactId : null,
    });
  }
  out.sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
  return out;
}

/** Save a NEW-conversation draft (no thread yet) into the real IMAP Drafts mailbox —
 *  the draft that would BE the first message. `prev` REPLACES an existing one (editing
 *  a new-conversation draft from the Drafts space). Throws on failure so the composer
 *  keeps the text. Invalidates the throttle so the next space read reflects it. */
export async function saveNewDraftLocalFirst(input: {
  to: { address: string; name: string | null }[];
  subject: string;
  body: string;
  bodyHtml?: string | null;
  prev?: { mailbox: string; uid: number } | null;
  // Where the draft landed, so a later save can REPLACE it rather than leave a
  // second copy. Without this an autosaving conversation would fill the
  // mailbox with versions of itself.
}): Promise<{ mailbox: string; uid: number } | null> {
  const accountId = await currentAccountId();
  if (!accountId) throw new Error("no active account");
  const resp = await relayPost<{ ok: true; uid: number | null; mailbox: string | null }>(
    "/api/sync/relay-draft",
    {
      kind: "saveNew",
      to: input.to,
      subject: input.subject,
      body: input.body,
      bodyHtml: input.bodyHtml ?? null,
      prev: input.prev ?? null,
    },
  );
  if (!resp?.ok) throw new Error("draft save failed");
  // Force the next Drafts read to re-fetch (so the new/updated draft shows), and drop
  // the replaced draft's stale snapshot entry immediately.
  lastDraftIngestAt = 0;
  if (input.prev && draftsSnapshot) {
    const prev = input.prev;
    draftsSnapshot = {
      at: draftsSnapshot.at,
      drafts: draftsSnapshot.drafts.filter((x) => !(x.mailbox === prev.mailbox && x.uid === prev.uid)),
    };
  }
  return resp.mailbox && resp.uid != null ? { mailbox: resp.mailbox, uid: resp.uid } : null;
}

/** Discard a shelf draft — one of this thread's OTHER IMAP drafts (never the one
 *  in the composer, which deleteDraftLocal handles). It isn't in the local `drafts`
 *  table, so this just removes the real-mailbox copy by its coordinates and prunes
 *  the shared snapshot so a throttled re-list can't resurrect it. */
export async function discardShelfDraftLocalFirst(
  mailbox: string,
  uid: number,
): Promise<void> {
  await relayPost("/api/sync/relay-draft", { kind: "delete", mailbox, uid });
  if (draftsSnapshot) {
    draftsSnapshot = {
      at: draftsSnapshot.at,
      drafts: draftsSnapshot.drafts.filter((d) => !(d.mailbox === mailbox && d.uid === uid)),
    };
  }
}

/** Swap a shelf draft into the composer slot. The CURRENT draft (if any) is
 *  mirrored to IMAP first — so it survives as a shelf draft — and only then the
 *  local row is re-pointed at the picked one. NOT quiet: a failed mirror throws
 *  and aborts the swap, otherwise the current text's only fresh copy would be
 *  overwritten below. */
export async function adoptShelfDraftLocalFirst(
  threadId: string,
  draft: { uid: number; mailbox: string; html: string; replyToMessageId?: string | null },
  // The reply target of the draft CURRENTLY in the composer — parked with its own
  // In-Reply-To so swapping drafts doesn't misfile the one being set aside.
  currentReplyToMessageId: string | null = null,
): Promise<void> {
  const accountId = await currentAccountId();
  if (!accountId) return;
  await promoteDraftLocalFirst(threadId, currentReplyToMessageId); // no-op when composer empty
  await clientUpsert("drafts", [
    {
      account_id: accountId,
      thread_id: threadId,
      html: draft.html,
      updated_at: Date.now(),
      mailbox: draft.mailbox,
      imap_uid: draft.uid,
      // Keep the local reply target in sync with the draft now in the composer, so a
      // navigate-away-without-typing right after adopting still restores its reply card.
      reply_to_message_id: draft.replyToMessageId ?? null,
    },
  ]);
}

function parseAddrs(json: unknown): AddressDTO[] {
  if (typeof json !== "string" || !json) return [];
  try {
    const arr = JSON.parse(json);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

// Mirrors groupThreadDTO() in lib/api/serialize.ts.
function toGroupDTO(t: GroupThreadRowLocal): GroupThreadDTO {
  return {
    threadId: t.id,
    contactId: t.contact_id,
    subject: t.subject,
    customName: cleanAlias(t.custom_name),
    snippet: t.snippet,
    lastMessageAt: t.last_message_at,
    unreadCount: t.unread_count,
    participants: parseAddrs(t.participants_json),
    muted: t.muted === 1,
    archived: t.archived === 1,
    inInbox: t.in_inbox !== 0,
    draftPreview: draftPreviewText(t.draft_html),
  };
}

// Mirrors threadDTO() in lib/api/serialize.ts. The threads-list path carries no
// thread_state join (same as the server's listThreadsByContact), so muted/
// archived/customName/silentBcc default and inInbox reads active — exactly the
// server's behavior for this view.
function toThreadDTO(t: ThreadRowLocal): ThreadDTO {
  return {
    id: t.id,
    contactId: t.contact_id,
    subject: t.subject,
    customName: cleanAlias(t.custom_name),
    snippet: t.snippet,
    lastMessageAt: t.last_message_at,
    messageCount: t.message_count,
    unreadCount: t.unread_count,
    participants: parseAddrs(t.participants_json),
    isGroup: t.is_group === 1,
    muted: (t.muted as number) === 1,
    archived: (t.archived as number) === 1,
    inInbox: (t.in_inbox as number) !== 0,
    silentBcc: parseAddrs(t.silent_bcc),
    draftPreview: draftPreviewText(t.draft_html),
  };
}

// The OPFS account whose data every local read must be scoped to. This MUST track
// the account the server session is authenticated as — otherwise, with a second
// mailbox added, reads resolve to the wrong account (the "thread not found in local
// store" bug) and the relay (authed as the active account) is handed another
// mailbox's rows.
//
// Resolution order:
//   1. The recorded active mailbox (active-account.ts), resolved email→id. This is
//      the authoritative choice and the ONLY correct one once >1 account is synced.
//      If that mailbox isn't synced into THIS browser yet (a freshly added/switched
//      account), we return null rather than fall back to a DIFFERENT account's data
//      — null makes ensureAccountId() bootstrap a sync for it, and stops a read path
//      from serving/relaying the wrong mailbox.
//   2. Legacy fallback (no active mailbox recorded — a store from before this
//      feature, until the first login/sync stamps it): the single most-recently
//      synced account, the original heuristic. Correct for the single-account case
//      and self-heals on the next sync, which records the active email.
//
// Delegates to getActiveAccountId() so reads and the sync-upload scope (sync.ts)
// resolve the active account identically — they MUST agree, or the sync would
// populate one account while reads point at another.
async function currentAccountId(): Promise<string | null> {
  return getActiveAccountId();
}

// Like currentAccountId, but bootstraps a first sync when no usable account id is
// available — which now covers TWO cases, both reported by currentAccountId() as a
// null id: (a) an empty store (first ever load), and (b) the server's active
// mailbox is known but hasn't been synced into THIS browser yet (a freshly added
// account, or a switch to one never opened here). In case (b) the sync fetches that
// exact mailbox (the relay is authed as it) and records its email, so the re-read
// resolves to it. A shared in-flight promise dedupes the parallel contacts+groups
// first-load so they don't each kick off a sync.
let bootstrapping: Promise<unknown> | null = null;
async function ensureAccountId(): Promise<string | null> {
  let id = await currentAccountId();
  if (!id) {
    // Don't swallow the sync error: a failed first sync (e.g. a zero-state account
    // with no browser credentials) must surface to the UI as the REAL message,
    // not collapse into a silent empty "no contacts". The shared in-flight promise
    // still dedupes the parallel contacts+groups first load; the latch is cleared
    // in finally so a later retry can start a fresh sync.
    if (!bootstrapping) {
      bootstrapping = runClientSync().finally(() => {
        bootstrapping = null;
      });
    }
    await bootstrapping;
    id = await currentAccountId();
  }
  return id;
}

/** Run a sync through the stateless relay (refresh). Returns the API-shaped
 *  result, or null to fall back to the server sync route. */
export async function syncLocalFirst(): Promise<
  | {
      ok: true;
      newCount: number;
      // New mail FOR THE USER (incoming + still unread) — what the arrival
      // flourish counts; see SyncResult.unreadArrivals.
      unreadArrivals: number;
      changes: { new: number; flags: number; deletes: number };
    }
  | null
> {
  const r = await runClientSync();
  // Piggyback the inbound Drafts scan on the refresh cadence (internally throttled to
  // ~10 min, so it doesn't add to the hot mailbox-scan volume). Fire-and-forget and
  // quiet — it's a convenience layer, never allowed to fail or slow down a sync.
  void ingestImapDraftsLocalFirst().catch(() => {});
  // Surface `changes` (flag updates / deletes), not just newCount: a read receipt
  // (✓✓) or bounce arrives as a FLAG change with no new message, and the open chat
  // needs to know to re-render it.
  return { ok: true, newCount: r.newCount, unreadArrivals: r.unreadArrivals, changes: r.changes };
}

/** Addresses the user can send "as" (the composer's From picker), from OPFS.
 *  Mirrors listSendAsAddresses() in lib/db/queries.ts: the account's own address
 *  plus every distinct From seen on mail we've sent. */
export async function identitiesLocalFirst(): Promise<string[]> {
  const accountId = await currentAccountId();
  if (!accountId) return [];
  const acct = await clientAll<{ email: string }>(
    `SELECT email FROM accounts WHERE id = ?`,
    [accountId],
  );
  const rows = await clientAll<{ e: string }>(
    `SELECT DISTINCT lower(from_email) AS e FROM messages
      WHERE account_id = ? AND direction = 'out' AND from_email IS NOT NULL`,
    [accountId],
  );
  const set = new Set<string>();
  const self = acct[0]?.email;
  if (self) set.add(self.toLowerCase());
  for (const r of rows) if (r.e) set.add(r.e);
  return [...set];
}

/** Contacts from OPFS, self-bootstrapping a first sync if the store is empty.
 *  Returns null when it can't serve locally, so the caller falls back to the API. */
export async function contactsLocalFirst(q?: string): Promise<ContactDTO[] | null> {
  const accountId = await ensureAccountId();
  if (!accountId) return null;
  const rows = await getContactsLocal(accountId, q);
  return rows.map(toContactDTO);
}

/**
 * Leave a channel: act on the sender's latest List-Unsubscribe, read from OPFS.
 *
 * Three ways out, best first:
 *   • "one-click" — RFC 8058. The relay POSTs; nothing opens, nothing to fill in.
 *   • "mailto"    — the relay sends a real unsubscribe mail from the user's address.
 *   • "http"      — we have only a link, so the CLIENT opens it and the user
 *                   finishes on the sender's page. Honest last resort.
 *
 * The one-click and mailto paths both go through the relay in one request, which
 * falls back internally: a sender that advertises one-click and then rejects it
 * still gets the mailto. Only when the relay can't do either do we hand over the
 * link — never silently, and never reported as if we'd unsubscribed.
 *
 * On success the moment is remembered locally (contact_state.unsubscribed_at) so
 * the channel bar can say "request sent on X". It is NOT a claim that the sender
 * complied — nothing in email tells us that.
 */
export async function unsubscribeLocalFirst(
  contactId: string,
): Promise<{ ok: true; method: "one-click" | "mailto" | "http"; url?: string } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const rows = await clientAll<{
    list_unsubscribe: string | null;
    list_unsubscribe_post: string | null;
  }>(
    `SELECT list_unsubscribe, list_unsubscribe_post FROM messages
      WHERE account_id = ? AND contact_id = ? AND list_unsubscribe IS NOT NULL
      ORDER BY COALESCE(internal_date, date) DESC LIMIT 1`,
    [accountId, contactId],
  );
  const targets = parseListUnsubscribe(
    rows[0]?.list_unsubscribe ?? null,
    rows[0]?.list_unsubscribe_post ?? null,
  );
  if (targets.oneClick || targets.mailto) {
    const resp = await relayPost<{ ok: true; method: "one-click" | "mailto" }>(
      "/api/sync/relay-action",
      {
        kind: "unsubscribe",
        ...(targets.oneClick ? { oneClick: targets.oneClick } : {}),
        ...(targets.mailto ? { mailto: targets.mailto } : {}),
      },
    );
    if (resp?.ok) {
      await markUnsubscribeRequested(accountId, contactId);
      return { ok: true, method: resp.method === "one-click" ? "one-click" : "mailto" };
    }
    if (targets.http) return { ok: true, method: "http", url: targets.http };
    return null;
  }
  if (targets.http) return { ok: true, method: "http", url: targets.http };
  return null;
}

/** Remember that we sent an unsubscribe request for this sender (local only). */
async function markUnsubscribeRequested(accountId: string, contactId: string): Promise<void> {
  await clientUpsert("contact_state", [
    { account_id: accountId, contact_id: contactId, unsubscribed_at: Date.now() },
  ]);
}

/** RSVP to a meeting invite: the SMTP reply runs on the relay; the response is
 *  recorded on the OPFS message. */
export async function rsvpLocalFirst(
  messageId: string,
  status: "accepted" | "declined" | "tentative",
): Promise<{ ok: true; status: string } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const rows = await clientAll<{ calendar_json: string | null }>(
    `SELECT calendar_json FROM messages WHERE account_id = ? AND id = ?`,
    [accountId, messageId],
  );
  if (!rows[0]?.calendar_json) return null;
  const resp = await relayPost("/api/sync/relay-action", {
    kind: "rsvp",
    calendarJson: rows[0].calendar_json,
    status,
  });
  if (!resp?.ok) return null;
  await clientExec(`UPDATE messages SET rsvp_status = ? WHERE account_id = ? AND id = ?`, [
    resp.status,
    accountId,
    messageId,
  ]);
  return { ok: true, status: resp.status };
}

// Deterministic id matching the relay's rekey — so a locally-created row lands on
// the SAME id sync would assign. This is the browser twin of the server's
// src/lib/sync/stable-id.ts: identical algorithm (SHA-1 over parts joined by \x00,
// truncated to STABLE_ID_LEN hex chars), but async via Web Crypto because the
// browser has no node:crypto. The two MUST stay in lockstep — a shared test vector
// in scripts/zerostate-selftest.ts asserts they produce the same output.
const STABLE_ID_LEN = 32;
async function stableId(...parts: (string | number | null | undefined)[]): Promise<string> {
  const data = new TextEncoder().encode(parts.map((p) => String(p ?? "")).join("\x00"));
  const buf = await crypto.subtle.digest("SHA-1", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, STABLE_ID_LEN);
}

/** Open (creating on first use) the self-chat ("Saved Messages") in OPFS, with the
 *  SAME stable id a synced self-email would get, so they merge. */
export async function savedMessagesLocalFirst(): Promise<{ contactId: string } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const accs = await clientAll<{ email: string; display_name: string | null }>(
    `SELECT email, display_name FROM accounts WHERE id = ?`,
    [accountId],
  );
  const email = accs[0]?.email;
  if (!email) return null;
  const cid = await stableId(accountId, "contact", email);
  const existing = await clientAll(`SELECT id FROM contacts WHERE account_id = ? AND id = ?`, [
    accountId,
    cid,
  ]);
  if (!existing.length) {
    await clientUpsert("contacts", [
      {
        id: cid,
        account_id: accountId,
        email,
        name: accs[0].display_name ?? email,
        message_count: 0,
        unread_count: 0,
        sender_type: "person",
      },
    ]);
  }
  return { contactId: cid };
}

/** Rewrite the server-form inline-image URLs the relay-source sanitizer emits
 *  (`/api/messages/{id}/attachments/{idx}?inline=1`) into blob URLs fetched from
 *  IMAP via relay-attachment — the same swap resolveAttachmentBlobs does for the
 *  normal message view. Without it those URLs 404 (no server attachment route in
 *  zero-state) and inline cid: images render broken in "show original". */
async function rewriteSourceInlineImages(
  html: string,
  messageId: string,
  mailbox: string,
  uid: number,
): Promise<string> {
  if (!mailbox || !uid) return html;
  const re = new RegExp(`/api/messages/${messageId}/attachments/(\\d+)(\\?inline=1)?`, "g");
  const indices = new Set<number>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) indices.add(Number(m[1]));
  if (!indices.size) return html;
  const blobByIdx = new Map<number, string>();
  await Promise.all(
    [...indices].map(async (idx) => {
      try {
        const f = await fetchAttachmentBlob(mailbox, uid, idx);
        if (f) blobByIdx.set(idx, f.url);
      } catch {
        /* leave the URL as-is on failure — a broken image beats a thrown render */
      }
    }),
  );
  return html.replace(re, (full, idx) => blobByIdx.get(Number(idx)) ?? full);
}

/** "Show original": ship the stored body_html to the relay for fidelity sanitize,
 *  then swap its inline-image URLs to relay-fetched blobs so cid: images render. */
export async function messageSourceLocalFirst(
  messageId: string,
): Promise<{ html: string } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const rows = await clientAll<{
    body_html: string | null;
    attachments_json: string | null;
    mailbox: string | null;
    imap_uid: number | null;
  }>(
    `SELECT body_html, attachments_json, mailbox, imap_uid
       FROM messages WHERE account_id = ? AND id = ?`,
    [accountId, messageId],
  );
  const m = rows[0];
  if (!m || !m.body_html) return null;
  const resp = await relayPost("/api/sync/relay-source", {
    messageId,
    bodyHtml: m.body_html,
    attachmentsJson: m.attachments_json,
  });
  if (typeof resp?.html !== "string") return null;
  const html = await rewriteSourceInlineImages(
    resp.html,
    messageId,
    m.mailbox ?? "",
    Number(m.imap_uid ?? 0),
  );
  return { html };
}

// Mirrors the search/starred route mapping → SearchResultDTO.
function toSearchDTO(m: SearchRowLocal): SearchResultDTO {
  return {
    messageId: m.id,
    threadId: m.thread_id,
    contactId: m.contact_id,
    subject: m.subject,
    snippet: m.snippet || makeSnippet(m.body_text ?? "") || null,
    fromName: m.from_name,
    fromEmail: m.from_email,
    date: m.date,
    direction: m.direction as SearchResultDTO["direction"],
  };
}

/** Local message search from OPFS. Returns null to fall back to the server. */
export async function searchLocalFirst(q: string): Promise<SearchResultDTO[] | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  if (q.trim().length < 2) return [];
  return (await searchMessagesLocal(accountId, q)).map(toSearchDTO);
}

/** Starred (\Flagged) messages from OPFS. */
export async function starredLocalFirst(): Promise<SearchResultDTO[] | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  return (await listFlaggedLocal(accountId)).map(toSearchDTO);
}

/** Contact profile sheet: groups-in-common + shared links, from OPFS. */
export async function contactProfileLocalFirst(
  contactId: string,
): Promise<{ groups: GroupThreadDTO[]; links: SharedLinkDTO[] } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const contact = await getContactLocal(accountId, contactId);
  if (!contact) return null;
  const groups = (await getGroupsInCommonLocal(accountId, contact.email)).map(toGroupDTO);
  const links = await getContactLinksLocal(accountId, contactId);
  return { groups, links };
}

/** Thread media tab: shared links from OPFS. (The attachment GALLERY needs part
 *  bytes via the relay — deferred; returns [] for now so nothing crashes.) */
export async function threadMediaLocalFirst(
  threadId: string,
): Promise<{ media: MediaItemDTO[]; links: SharedLinkDTO[] } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const links = await getThreadLinksLocal(accountId, threadId);
  return { media: [], links };
}

/** Contact media tab (attachment gallery) — deferred (needs part bytes via relay);
 *  returns [] so the UI shows an empty gallery instead of 404ing. */
export async function contactMediaLocalFirst(contactId: string): Promise<MediaItemDTO[] | null> {
  void contactId;
  const accountId = await currentAccountId();
  if (!accountId) return null;
  return [];
}

/** Group conversations from OPFS. Self-bootstraps a sync if the store is empty
 *  (so the parallel first load with contacts doesn't fall back). */
export async function groupsLocalFirst(): Promise<GroupThreadDTO[] | null> {
  const accountId = await ensureAccountId();
  if (!accountId) return null;
  const rows = await getGroupsLocal(accountId);
  return rows.map(toGroupDTO);
}

/** A contact's chat (header contact + its topic list) from OPFS. Returns null to
 *  fall back to the server route. */
export async function threadsLocalFirst(
  contactId: string,
): Promise<{ contact: ContactDTO; threads: ThreadDTO[] } | null> {
  // ensureAccountId (not currentAccountId): opening a contact can be the FIRST
  // thing that runs after a switch/add to a mailbox not yet in this browser, where
  // currentAccountId() returns null until a sync lands. Bootstrap that sync here so
  // the chat opens instead of surfacing a spurious "contact not found".
  const accountId = await ensureAccountId();
  if (!accountId) return null;
  const c = await getContactLocal(accountId, contactId);
  if (!c) return null;
  const threads = (await getThreadsForContactLocal(accountId, contactId)).map(toThreadDTO);
  return { contact: toContactDTO(c), threads };
}

type Row = Record<string, unknown>;

/** Apply the LOCAL (🟡) fields of a contact-state patch straight to OPFS (instant,
 *  no server). pinned/muted/snoozed/customName have no IMAP side. Returns
 *  `imapPending` = true when the patch ALSO carries seen/archived, which need an
 *  IMAP round-trip (NOT done locally — a local-only seen would be reverted by the
 *  next reconcile). null → no OPFS account yet, caller falls back to server. */
/** The fields of a state row that travel, i.e. everything but the keys. The
 *  column names ARE the field names the other devices will see, so there is one
 *  vocabulary end to end rather than a mapping that can drift. */
function travelling(row: Row): Record<string, StateValue> {
  const out: Record<string, StateValue> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === "account_id" || k === "contact_id" || k === "thread_id") continue;
    out[k] = (v ?? null) as StateValue;
  }
  return out;
}

export async function contactStateLocal(
  contactId: string,
  patch: {
    pinned?: boolean;
    muted?: boolean;
    archived?: boolean;
    seen?: boolean;
    snoozedUntil?: number | null;
    customName?: string | null;
  },
): Promise<{ imapPending: boolean } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const row: Row = { account_id: accountId, contact_id: contactId };
  let hasLocal = false;
  if (patch.pinned !== undefined) ((row.pinned = patch.pinned ? 1 : 0), (hasLocal = true));
  if (patch.muted !== undefined) ((row.muted = patch.muted ? 1 : 0), (hasLocal = true));
  if (patch.snoozedUntil !== undefined) ((row.snoozed_until = patch.snoozedUntil), (hasLocal = true));
  if (patch.customName !== undefined) ((row.custom_name = cleanAlias(patch.customName)), (hasLocal = true));
  if (hasLocal) {
    await clientUpsert("contact_state", [row]);
    // AND record it as a travelling decision. The upsert above is what this
    // screen reads back in a moment; this is what reaches the user's other
    // devices. Doing only the first would leave this device quietly disagreeing
    // with all the others, for ever.
    await recordContactState(accountId, contactId, travelling(row));
  }
  return { imapPending: patch.seen !== undefined || patch.archived !== undefined };
}

/** Same for a thread/group: customName/muted/silentBcc are local; seen/archived
 *  need IMAP (imapPending). */
export async function threadStateLocal(
  threadId: string,
  patch: {
    customName?: string | null;
    muted?: boolean;
    archived?: boolean;
    seen?: boolean;
    silentBcc?: { address: string; name: string | null }[] | null;
  },
): Promise<{ imapPending: boolean } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const row: Row = { account_id: accountId, thread_id: threadId };
  let hasLocal = false;
  if (patch.customName !== undefined) ((row.custom_name = cleanAlias(patch.customName)), (hasLocal = true));
  if (patch.muted !== undefined) ((row.muted = patch.muted ? 1 : 0), (hasLocal = true));
  if (patch.silentBcc !== undefined)
    ((row.silent_bcc = JSON.stringify(patch.silentBcc ?? [])), (hasLocal = true));
  if (hasLocal) {
    await clientUpsert("thread_state", [row]);
    await recordThreadState(accountId, threadId, travelling(row));
  }
  return { imapPending: patch.seen !== undefined || patch.archived !== undefined };
}

/** Forward messages via the relay; persist the resulting target rows into OPFS
 *  and return the (stable) ids to navigate to. Null → fall back to the server. */
export async function forwardLocalFirst(
  messageIds: string[],
  target: { to?: { address: string; name: string | null }[]; contactId?: string; threadId?: string },
  mode: "inline" | "plain" | "eml",
  note?: { text: string; html?: string | null },
): Promise<{ ok: true; threadId: string; contactId: string } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  if (!messageIds.length) return null;
  const ph = messageIds.map(() => "?").join(", ");
  const sourceMessages = await clientAll<Row>(
    `SELECT * FROM messages WHERE account_id = ? AND id IN (${ph})`,
    [accountId, ...messageIds],
  );
  let targetContact: Row | null = null;
  let targetThread: Row | null = null;
  let targetMessages: Row[] = [];
  if (target.threadId) {
    targetThread = (await getThreadRowLocal(accountId, target.threadId)) ?? null;
    targetMessages = (await getMessagesForThreadLocal(accountId, target.threadId)) as unknown as Row[];
    if (targetThread) {
      targetContact = ((await getContactLocal(accountId, String(targetThread.contact_id))) ?? null) as Row | null;
    }
  } else if (target.contactId) {
    targetContact = ((await getContactLocal(accountId, target.contactId)) ?? null) as Row | null;
    targetMessages = await clientAll<Row>(
      `SELECT * FROM messages WHERE account_id = ? AND contact_id = ?`,
      [accountId, target.contactId],
    );
  }
  const resp = await relayPost("/api/sync/relay-forward",{
      messageIds,
      threadId: target.threadId,
      contactId: target.contactId,
      to: target.to,
      mode,
      note: note?.text,
      noteHtml: note?.html,
      sourceMessages,
      targetContact,
      targetThread,
      targetMessages,
    });
  if (!resp?.ok) return null;
  if (resp.raw?.contacts?.length) await clientUpsert("contacts", resp.raw.contacts);
  if (resp.raw?.threads?.length) await clientUpsert("threads", resp.raw.threads);
  if (resp.raw?.messages?.length) await clientUpsert("messages", resp.raw.messages);
  return { ok: true, threadId: resp.threadId, contactId: resp.contactId };
}

/** Open a new conversation via the relay (SMTP + create rows in RAM), persist the
 *  new contact/thread/message into OPFS, and return the API shape with stable ids
 *  to navigate into. Null → fall back to the server route. */
export async function composeLocalFirst(input: {
  to: { address: string; name: string | null }[];
  cc?: { address: string; name: string | null }[];
  subject: string;
  body: string;
  bodyHtml?: string | null;
  fromAddress?: string;
  files?: File[];
}): Promise<{ ok: true; threadId: string; contactId: string; message: MessageDTO } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const { files, ...rest } = input;
  // This route hydrates no messages at all, so the relay's own send-as scan comes up
  // empty and ANY picked alias would fall back to the primary address — ship ours.
  const fields = {
    ...rest,
    sendAsAddresses: input.fromAddress ? await identitiesLocalFirst() : undefined,
  };
  const resp =
    files && files.length
      ? await relayPostForm("/api/sync/relay-compose", fields, files)
      : await relayPost("/api/sync/relay-compose", fields);
  if (!resp?.ok) return null;
  if (resp.raw?.contact) await clientUpsert("contacts", [resp.raw.contact]);
  if (resp.raw?.thread) await clientUpsert("threads", [resp.raw.thread]);
  if (resp.raw?.message) await clientUpsert("messages", [resp.raw.message]);
  return { ok: true, threadId: resp.threadId, contactId: resp.contactId, message: resp.message };
}

/** Send a text reply via the relay (SMTP + append-to-Sent on the server, in RAM),
 *  then persist the new message + refreshed thread into OPFS. Attachments ride up as
 *  raw multipart parts (not base64-in-JSON). Null → fall back to the server route. */
export async function sendLocalFirst(input: {
  threadId: string;
  contactId: string;
  body: string;
  bodyHtml?: string | null;
  replyToMessageId: string | null;
  replyAll?: boolean;
  toOverride?: { address: string; name: string | null }[];
  includeHistory?: boolean;
  fromAddress?: string;
  files?: File[];
}): Promise<{ ok: true; message: MessageDTO } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const thread = await getThreadRowLocal(accountId, input.threadId);
  if (!thread) return null;
  const contact = await getContactLocal(accountId, input.contactId);
  const messages = await getMessagesForThreadLocal(accountId, input.threadId);
  // Ship the thread's owner-local state (silent_bcc lives there, NOT on `threads`)
  // so the relay can auto-Bcc persistent silent members on this send.
  const threadState = await getThreadStateLocal(accountId, input.threadId);

  // The non-file fields (body, recipients, thread context) — files go as parts.
  const { files, ...rest } = input;
  const fields = {
    ...rest,
    // Which addresses the user may send "as". We ship OUR list because the relay's
    // is derived by scanning `messages`, and it only ever holds this thread's slice —
    // so an alias the user really owns but hasn't used HERE looks unowned, and the
    // send silently goes out from the primary address instead (see resolveFrom).
    // Only when an alias was actually picked; resolveFrom ignores it otherwise.
    sendAsAddresses: input.fromAddress ? await identitiesLocalFirst() : undefined,
    contact: contact ?? null,
    thread,
    threadState: threadState ?? null,
    messages,
  };
  const resp =
    files && files.length
      ? await relayPostForm("/api/sync/relay-send", fields, files)
      : await relayPost("/api/sync/relay-send", fields);
  if (!resp?.ok) return null;
  // The mail is ALREADY delivered by the time the relay answers ok. So the local
  // persist must never throw the send into "failed" — that would make the user
  // re-send and double-deliver a real email (same law send.ts enforces server-side).
  // On a persist hiccup we log and return ok anyway; the next sync reconciles the
  // row into OPFS. Thread before message (parent first).
  try {
    if (resp.rawThread) await clientUpsert("threads", [resp.rawThread]);
    if (resp.raw) await clientUpsert("messages", [resp.raw]);
    // Bubble the CONTACT to the top of the chat list. rawThread above refreshes the
    // THREAD aggregate (so the topic rises in the contact's topic list, and a group
    // rises in the groups/all list — groups are ordered by their thread row), but the
    // contact's OWN last_message_at/snippet are not — so without this the chat list
    // keeps the contact in its old slot even though they're now the most recent.
    // Scoped to is_group=0 via CONTACT_AGGREGATE_SET, and only for a 1:1 send, so a
    // GROUP message never bubbles a member contact (it only bubbles the group row).
    if (thread.is_group !== 1 && thread.contact_id) {
      await clientExec(
        `UPDATE contacts SET ${CONTACT_AGGREGATE_SET} WHERE account_id = ? AND id = ?`,
        [accountId, String(thread.contact_id)],
      );
    }
  } catch (e) {
    console.error("[sendLocalFirst] persist failed (message WAS delivered):", e);
  }
  return { ok: true, message: resp.message };
}

/** Star / unstar a message: the IMAP \Flagged change runs on the relay; the
 *  updated row is persisted to OPFS. Null → fall back to the server route. */
export async function setFlagLocalFirst(
  messageId: string,
  flagged: boolean,
): Promise<{ ok: true; message: MessageDTO } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const rows = await clientAll<Row>(
    `SELECT * FROM messages WHERE account_id = ? AND id = ?`,
    [accountId, messageId],
  );
  const message = rows[0];
  if (!message) return null;
  const resp = await relayPost("/api/sync/relay-action",{ kind: "flag", messageId, flagged, message });
  if (!resp?.ok) return null;
  if (resp.raw) await clientUpsert("messages", [resp.raw]);
  return { ok: true, message: resp.message };
}

/** Reply to a sender's read-receipt request with our own MDN. The SMTP send runs
 *  on the relay; the row (now mdn_sent=1) is persisted so the affordance clears.
 *  Only called from a deliberate user tap. Null → fall back to the server route. */
export async function sendReceiptLocalFirst(
  messageId: string,
): Promise<{ ok: true; message: MessageDTO } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const rows = await clientAll<Row>(
    `SELECT * FROM messages WHERE account_id = ? AND id = ?`,
    [accountId, messageId],
  );
  const message = rows[0];
  if (!message) return null;
  const resp = await relayPost("/api/sync/relay-action", {
    kind: "sendReceipt",
    messageId,
    message,
  });
  if (!resp?.ok) return null;
  if (resp.raw) await clientUpsert("messages", [resp.raw]);
  return { ok: true, message: resp.message };
}

/** Mark a contact's whole chat read/unread: the \Seen change runs on the relay
 *  (over the contact's messages), and the updated rows are persisted to OPFS. */
export async function contactSeenLocalFirst(
  contactId: string,
  seen: boolean,
): Promise<{ ok: true } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const threads = await clientAll<Row>(
    `SELECT * FROM threads WHERE account_id = ? AND contact_id = ?`,
    [accountId, contactId],
  );
  const messages = await clientAll<Row>(
    `SELECT * FROM messages WHERE account_id = ? AND contact_id = ?`,
    [accountId, contactId],
  );
  const resp = await relayPost("/api/sync/relay-action",{ kind: "seenContact", contactId, seen, threads, messages });
  if (!resp?.ok) return null;
  if (Array.isArray(resp.rawMessages) && resp.rawMessages.length) {
    await clientUpsert("messages", resp.rawMessages);
  }
  // Persist the recomputed unread_count aggregates so a list reload doesn't revert
  // the badge to the stale OPFS value.
  if (Array.isArray(resp.rawThreads) && resp.rawThreads.length) {
    await clientUpsert("threads", resp.rawThreads);
  }
  // The contact's OWN unread_count is recomputed here, not shipped back by the
  // relay: the :memory: DB holds no contacts row (we send only threads/messages),
  // so its recompute can't reach one. Off the rows we just persisted above.
  await clientExec(
    `UPDATE contacts SET ${CONTACT_AGGREGATE_SET} WHERE account_id = ? AND id = ?`,
    [accountId, contactId],
  );
  return { ok: true };
}

/** Mark a thread/topic read/unread via the relay; persist the updated rows. */
export async function threadSeenLocalFirst(
  threadId: string,
  seen: boolean,
): Promise<{ ok: true } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const thread = await getThreadRowLocal(accountId, threadId);
  if (!thread) return null;
  const messages = await getMessagesForThreadLocal(accountId, threadId);
  const resp = await relayPost("/api/sync/relay-action",{ kind: "seenThread", threadId, seen, thread, messages });
  if (!resp?.ok) return null;
  // The explicit "mark as read" menu action — a different path from opening the
  // conversation, which is handled where relay-thread commits the read.
  if (seen) {
    cancelConversationNotification(
      conversationIdentity(typeof thread.thread_key === "string" ? thread.thread_key : null),
    );
  }
  if (Array.isArray(resp.rawMessages) && resp.rawMessages.length) {
    await clientUpsert("messages", resp.rawMessages);
  }
  // Persist the recomputed thread unread_count so a list reload keeps the badge.
  if (resp.rawThread) await clientUpsert("threads", [resp.rawThread]);
  // A topic's badge rolls up into its contact's, so the owning contact has to be
  // recomputed too — else the chat list keeps the stale count and the mark
  // read/unread only "sticks" one level down. Same reason as contactSeenLocalFirst:
  // the relay's :memory: DB has no contacts row to recompute. Skipped for a group
  // thread, whose messages a contact's 1:1 aggregate excludes anyway (is_group = 0).
  const contactId = String(thread.contact_id);
  if (thread.is_group !== 1 && contactId) {
    await clientExec(
      `UPDATE contacts SET ${CONTACT_AGGREGATE_SET} WHERE account_id = ? AND id = ?`,
      [accountId, contactId],
    );
  }
  // Repaint the co-mounted desktop panes (topics list + contact rail) from the
  // counts we just recomputed, exactly as the read-on-open commit does — they hold
  // the pre-action badge otherwise. Authoritative reads, not optimistic guesses.
  const [fresh] = await clientAll<{ threadUnread: number; contactUnread: number }>(
    `SELECT (SELECT unread_count FROM threads WHERE account_id = ? AND id = ?)   AS threadUnread,
            (SELECT unread_count FROM contacts WHERE account_id = ? AND id = ?)  AS contactUnread`,
    [accountId, threadId, accountId, contactId],
  );
  emitUnreadChanged({
    contactId,
    threadId,
    threadUnread: fresh?.threadUnread ?? 0,
    contactUnread: fresh?.contactUnread ?? 0,
  });
  return { ok: true };
}

/** Archive / un-archive a thread (IMAP inbox move on the relay); persist rows. */
export async function threadInboxLocalFirst(
  threadId: string,
  inInbox: boolean,
): Promise<{ ok: true } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const thread = await getThreadRowLocal(accountId, threadId);
  if (!thread) return null;
  const messages = await getMessagesForThreadLocal(accountId, threadId);
  const resp = await relayPost("/api/sync/relay-action",{ kind: "inboxThread", threadId, inInbox, thread, messages });
  if (!resp?.ok) return null;
  if (Array.isArray(resp.rawMessages) && resp.rawMessages.length) {
    await clientUpsert("messages", resp.rawMessages);
  }
  return { ok: true };
}

/** Archive / un-archive a contact's 1:1 (IMAP inbox move on the relay). */
export async function contactInboxLocalFirst(
  contactId: string,
  inInbox: boolean,
): Promise<{ ok: true } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const contact = await getContactLocal(accountId, contactId);
  const threads = await clientAll<Row>(
    `SELECT * FROM threads WHERE account_id = ? AND contact_id = ?`,
    [accountId, contactId],
  );
  const messages = await clientAll<Row>(
    `SELECT * FROM messages WHERE account_id = ? AND contact_id = ?`,
    [accountId, contactId],
  );
  const resp = await relayPost("/api/sync/relay-action",{ kind: "inboxContact", contactId, inInbox, contact: contact ?? null, threads, messages });
  if (!resp?.ok) return null;
  if (Array.isArray(resp.rawMessages) && resp.rawMessages.length) {
    await clientUpsert("messages", resp.rawMessages);
  }
  return { ok: true };
}

// Build (don't run) the tombstone INSERTs for a set of message ids, so callers can
// fold them into a single all-or-nothing clientBatch alongside their deletes.
function tombstoneStmts(
  accountId: string,
  messageIds: unknown[],
  now: number,
): { sql: string; params: unknown[] }[] {
  const stmts: { sql: string; params: unknown[] }[] = [];
  const ids: string[] = [];
  for (const id of messageIds) {
    if (typeof id === "string" && id) {
      ids.push(id);
      stmts.push({
        sql: `INSERT OR IGNORE INTO deleted_messages (account_id, message_id, deleted_at) VALUES (?, ?, ?)`,
        params: [accountId, id, now],
      });
    }
  }
  // Send the deletion to the user's other devices too. A tombstone is the one
  // piece of this layer that MUST travel: without it, the next sync on another
  // device cheerfully brings the message back, and the user deletes it again.
  //
  // Deliberately NOT folded into the caller's transaction. That batch is about
  // the local tables being consistent with each other; this is a separate
  // concern, and letting a failure to record the travelling copy roll back an
  // actual deletion would be the wrong trade.
  if (ids.length) void recordDeletedMessages(accountId, ids, now);
  return stmts;
}

// Mirror of recomputeContact()/deleteContactIfEmpty() for the OPFS layer: re-derive
// a contact's 1:1 aggregates (NON-group threads only), then drop the contact + its
// state if it no longer owns ANY thread. Folded into a delete batch so the contact
// row never lingers with a stale snippet/badge after its last topic is removed.
function recomputeContactStmts(
  accountId: string,
  contactId: string,
): { sql: string; params: unknown[] }[] {
  return [
    {
      sql: `UPDATE contacts SET ${CONTACT_AGGREGATE_SET}
            WHERE account_id = ? AND id = ?`,
      params: [accountId, contactId],
    },
    {
      sql: `DELETE FROM contact_state WHERE account_id = ? AND contact_id = ?
              AND NOT EXISTS (SELECT 1 FROM threads WHERE account_id = ? AND contact_id = ?)`,
      params: [accountId, contactId, accountId, contactId],
    },
    {
      sql: `DELETE FROM contacts WHERE account_id = ? AND id = ?
              AND NOT EXISTS (SELECT 1 FROM threads WHERE account_id = ? AND contact_id = ?)`,
      params: [accountId, contactId, accountId, contactId],
    },
  ];
}

/** Delete a whole topic/group (IMAP Trash on the relay), then drop it from OPFS
 *  and tombstone its messages so reconcile can't resurrect them. */
export async function deleteThreadLocalFirst(threadId: string): Promise<{ ok: true } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const thread = await getThreadRowLocal(accountId, threadId);
  if (!thread) return null;
  const messages = await getMessagesForThreadLocal(accountId, threadId);
  const resp = await relayPost("/api/sync/relay-action",{ kind: "deleteThread", threadId, thread, messages });
  if (!resp?.ok) return null;
  // One transaction: tombstone + drop messages/thread/state together, so a mid-way
  // failure can't leave an orphaned empty thread row (the IMAP Trash-move already
  // ran on the relay, so a partial local state would never self-heal). Then
  // recompute the owning contact (and drop it if this was its last topic), exactly
  // as deleteThreadCache does server-side — else the contact lingers with a stale
  // snippet/badge bled in from the deleted thread.
  const now = Date.now();
  await clientBatch([
    ...tombstoneStmts(accountId, messages.map((m) => m.message_id), now),
    { sql: `DELETE FROM messages WHERE account_id = ? AND thread_id = ?`, params: [accountId, threadId] },
    { sql: `DELETE FROM threads WHERE account_id = ? AND id = ?`, params: [accountId, threadId] },
    { sql: `DELETE FROM thread_state WHERE account_id = ? AND thread_id = ?`, params: [accountId, threadId] },
    ...(thread.contact_id
      ? recomputeContactStmts(accountId, String(thread.contact_id))
      : []),
  ]);
  return { ok: true };
}

/** Delete a whole contact + all its 1:1 topics (IMAP Trash on the relay), then
 *  drop them from OPFS and tombstone the messages. */
export async function deleteContactLocalFirst(contactId: string): Promise<{ ok: true } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const contact = await getContactLocal(accountId, contactId);
  // ONLY the contact's 1:1 (is_group=0) topics belong to them alone — a group they
  // merely take part in belongs to everyone and must survive. The relay's
  // deleteContact only Trash-moves the direct messages (getContactDirectMessageStubs),
  // so deleting/tombstoning group rows locally would orphan a still-live group AND
  // tombstone its Message-IDs, permanently barring it from re-syncing back. Match
  // the server: scope every local delete to the direct threads.
  const directThreads = await clientAll<Row>(
    `SELECT * FROM threads WHERE account_id = ? AND contact_id = ? AND is_group = 0`,
    [accountId, contactId],
  );
  const directThreadIds = directThreads.map((t) => String(t.id));
  // Ship every thread/message for hydration accuracy (the relay re-filters to direct
  // on its side), but only the direct messages are deleted/tombstoned locally.
  const threads = await clientAll<Row>(
    `SELECT * FROM threads WHERE account_id = ? AND contact_id = ?`,
    [accountId, contactId],
  );
  const messages = await clientAll<Row>(
    `SELECT * FROM messages WHERE account_id = ? AND contact_id = ?`,
    [accountId, contactId],
  );
  const directMessages = messages.filter((m) =>
    directThreadIds.includes(String(m.thread_id)),
  );
  const resp = await relayPost("/api/sync/relay-action",{ kind: "deleteContact", contactId, contact: contact ?? null, threads, messages });
  if (!resp?.ok) return null;
  // Atomic, same reasoning as deleteThreadLocalFirst. Drop only the direct threads
  // and their messages; then recompute the contact and drop it iff it owns no
  // remaining (group) threads — mirror of deleteContactCache + deleteContactIfEmpty.
  const now = Date.now();
  const idPh = directThreadIds.map(() => "?").join(", ");
  await clientBatch([
    ...tombstoneStmts(accountId, directMessages.map((m) => m.message_id), now),
    ...(directThreadIds.length
      ? [
          {
            sql: `DELETE FROM messages WHERE account_id = ? AND thread_id IN (${idPh})`,
            params: [accountId, ...directThreadIds],
          },
          {
            sql: `DELETE FROM thread_state WHERE account_id = ? AND thread_id IN (${idPh})`,
            params: [accountId, ...directThreadIds],
          },
          {
            sql: `DELETE FROM threads WHERE account_id = ? AND id IN (${idPh})`,
            params: [accountId, ...directThreadIds],
          },
        ]
      : []),
    ...recomputeContactStmts(accountId, contactId),
  ]);
  return { ok: true };
}

/** "Delete for me" a message: the IMAP Trash-move runs on the relay; on success
 *  the row is removed from OPFS and tombstoned so reconcile can't resurrect it.
 *  Null → fall back to the server route. */
export async function deleteMessageLocalFirst(
  messageId: string,
): Promise<{ ok: true } | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const rows = await clientAll<Row>(
    `SELECT * FROM messages WHERE account_id = ? AND id = ?`,
    [accountId, messageId],
  );
  const message = rows[0];
  if (!message) return null;
  const resp = await relayPost("/api/sync/relay-action",{ kind: "delete", messageId, message });
  if (!resp?.ok) return null;
  // Tombstone + delete together so we can never drop the row but lose the tombstone
  // (which would let the next sync resurrect the message). The two recomputes mirror
  // deleteMessage's own transaction server-side: the relay runs them too, but against
  // a :memory: DB holding ONLY this message row — no threads/contacts to update — so
  // the aggregates are ours to fix. Without them the thread/contact keep the deleted
  // message's snippet + last_message_at (the list shows text that no longer exists),
  // and deleting a topic's last message leaves message_count > 0, i.e. exactly the
  // empty ghost topic the list's message_count filter exists to prevent.
  await clientBatch([
    ...tombstoneStmts(accountId, [message.message_id], Date.now()),
    { sql: `DELETE FROM messages WHERE account_id = ? AND id = ?`, params: [accountId, messageId] },
    {
      sql: `UPDATE threads SET ${THREAD_AGGREGATE_SET} WHERE account_id = ? AND id = ?`,
      params: [accountId, String(message.thread_id)],
    },
    {
      sql: `UPDATE contacts SET ${CONTACT_AGGREGATE_SET} WHERE account_id = ? AND id = ?`,
      params: [accountId, String(message.contact_id)],
    },
  ]);
  return { ok: true };
}

// Map an OPFS message row to a MessageDTO for an INSTANT first paint — plain text
// only. CRITICAL: bodyHtml is forced null. The OPFS body_html is the RAW synced HTML
// (the server's messageDTO is what sanitizes it); rendering it directly would be an
// XSS hole. So the instant bubble shows the safe plain `bodyText`, and the relay
// refine (messagesLocalFirst) replaces it with the sanitized rich body a beat later.
// The rich extras (attachments, quotes, calendar, OTP, receipts…) also fill in then.
function toLocalMessageDTO(m: Row): MessageDTO {
  const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
  return {
    id: String(m.id),
    threadId: String(m.thread_id ?? ""),
    direction: ((m.direction as MessageDTO["direction"]) ?? "in"),
    fromEmail: (m.from_email as string) ?? null,
    fromName: (m.from_name as string) ?? null,
    to: parseAddrs(m.to_json),
    cc: parseAddrs(m.cc_json),
    subject: (m.subject as string) ?? null,
    date: num(m.date),
    orderAt: num(m.internal_date ?? m.date),
    snippet: (m.snippet as string) ?? null,
    attachments: [],
    bodyText: (m.body_text as string) ?? null,
    bodyHtml: null, // never render unsanitized OPFS html — see note above
    quoted: null,
    quotedHtml: false,
    quotedPreview: null,
    quoteChain: [],
    hasBody: !!(m.body_text || m.body_html),
    seen: num(m.seen) === 1,
    flagged: num(m.flagged) === 1,
    hasAttachments: num(m.has_attachments) === 1,
    inReplyTo: (m.in_reply_to as string) ?? null,
    messageId: (m.message_id as string) ?? null,
    mailbox: (m.mailbox as string) ?? null,
    imapUid: m.imap_uid == null ? null : num(m.imap_uid),
    verified: false,
    otp: null,
    calendar: null,
    rsvpStatus: null,
    tracking: null,
    amount: null,
  };
}

/** Instant, RELAY-FREE first paint for a thread that has no localStorage snapshot
 *  yet (a first-ever open): read its rows straight from OPFS and return plain-text
 *  bubbles, so the chat appears immediately instead of waiting on the relay-thread
 *  round-trip. messagesLocalFirst then refines it with the server-serialized rich
 *  bodies. Null → nothing local to show (let the relay path own the open). */
export async function messagesLocalPlainFirst(threadId: string): Promise<{
  thread: ThreadDTO;
  contact: ContactDTO | null;
  messages: MessageDTO[];
} | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const thread = await getThreadRowLocal(accountId, threadId);
  if (!thread) return null;
  const rows = await getMessagesForThreadLocal(accountId, threadId);
  if (!rows.length) return null;
  const contact = await getContactLocal(accountId, String(thread.contact_id));
  return {
    thread: toThreadDTO(thread),
    contact: contact ? toContactDTO(contact) : null,
    messages: (rows as unknown as Row[]).map(toLocalMessageDTO),
  };
}

/** Open a thread: ship its rows to the relay (which fetches any missing bodies via
 *  IMAP and serializes with the real server messageDTO — sanitize/quote stay on
 *  the server), persist returned bodies, and return API-shaped DTOs. Null → fall
 *  back to the server route. */
export async function messagesLocalFirst(
  threadId: string,
  withBodies: boolean,
  // Commit "actually read" (flip \Seen + MDN + badge recompute). The caller passes
  // false for the body fetch and true only once the load resolved while still on the
  // thread, so backing out mid-load never confirms an unread message.
  markRead = false,
  // Resolve attachment/inline blobs (a DISPLAY concern). Callers that discard the
  // result — warm (snapshot prefetch) and the markRead-only commit — pass false, so
  // we don't waste relay-attachment fetches, save dead blob URLs, or revoke the
  // on-screen thread's blobs. Defaults true (the display path).
  resolveBlobs = true,
): Promise<{
  thread: ThreadDTO;
  contact: ContactDTO | null;
  messages: MessageDTO[];
  bodiesError?: boolean;
} | null> {
  // ensureAccountId (not currentAccountId): a thread can be opened (deep link, route
  // restore) right after a switch/add, before the chat-list bootstrap has synced the
  // now-active mailbox — currentAccountId() would return null and throw the very
  // "thread not found in local store" this fix targets. Bootstrap the sync first.
  const accountId = await ensureAccountId();
  if (!accountId) return null;
  const thread = await getThreadRowLocal(accountId, threadId);
  if (!thread) return null;
  const contact = await getContactLocal(accountId, String(thread.contact_id));
  const messages = await getMessagesForThreadLocal(accountId, threadId);
  // Ship owner-local thread state so the relay's threadDTO carries silent_bcc back —
  // else getThread reads NULL from the empty :memory: thread_state and the silent-
  // member list (and indicator) is wiped on every open.
  const threadState = await getThreadStateLocal(accountId, threadId);
  // Same for the CONTACT's state: getContact LEFT JOINs contact_state for the alias,
  // so without this its contactDTO comes back customName:null and the chat header
  // reverts a renamed contact to their real name on every open.
  const contactState = await getContactStateLocal(accountId, String(thread.contact_id));

  // Does this thread hold a message we sent that the server has not been matched
  // to yet? Only then is the reconcile worth a round trip — and only on a real
  // display open (resolveBlobs), never on the warm prefetch that runs for many
  // chats at once.
  const reconcileSent =
    resolveBlobs &&
    (messages as unknown as { direction?: string; imap_uid?: number; message_id?: string | null }[]).some(
      (m) => m.direction === "out" && !m.imap_uid && !!m.message_id,
    );
  const resp = await relayPost("/api/sync/relay-thread",{ threadId, withBodies, markRead, reconcileSent, contact: contact ?? null, thread, threadState: threadState ?? null, contactState: contactState ?? null, messages });
  if (!resp?.ok) return null;

  // Opening a conversation IS reading it, so its notification comes down.
  //
  // Here rather than in threadSeenLocalFirst, which is the explicit "mark as
  // read" menu action and NOT the path an opened chat takes — a distinction I
  // had wrong, and only noticed because the notification stayed put on a
  // conversation I had just read. Android clears a notification when it is
  // TAPPED, which is precisely the case that needed no help; this covers
  // arriving any other way.
  if (markRead) {
    cancelConversationNotification(
      conversationIdentity(typeof thread.thread_key === "string" ? thread.thread_key : null),
    );
  }

  // Persist any bodies the relay fetched (ids are the client's stable ids → in-place).
  if (Array.isArray(resp.rawMessages) && resp.rawMessages.length) {
    await clientUpsert("messages", resp.rawMessages);
  }
  // The read commit flips \Seen (persisted by the upsert above) but NOT the
  // thread/contact unread_count AGGREGATE the lists render their badge from. Recompute
  // both from the now-persisted seen flags — only when we actually marked read, so a
  // plain body fetch leaves the badge alone. Without this the badge stays put after
  // you read a chat ("entered but it still shows unread").
  if (markRead) {
    await clientBatch([
      {
        sql: `UPDATE threads SET unread_count =
                (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id AND seen = 0)
              WHERE account_id = ? AND id = ?`,
        params: [accountId, threadId],
      },
      {
        sql: `UPDATE contacts SET unread_count =
                (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id
                   WHERE m.contact_id = contacts.id AND t.is_group = 0 AND m.seen = 0)
              WHERE account_id = ? AND id = ?`,
        params: [accountId, String(thread.contact_id)],
      },
    ]);
    // Tell any co-mounted lists (the desktop topics pane + contact rail, which stay
    // mounted beside the open chat) to repaint their badge from the counts we just
    // recomputed — otherwise they keep showing "unread" until the next sync. The
    // read is the authoritative post-recompute value, not an optimistic guess.
    const [fresh] = await clientAll<{ threadUnread: number; contactUnread: number }>(
      `SELECT (SELECT unread_count FROM threads WHERE account_id = ? AND id = ?)   AS threadUnread,
              (SELECT unread_count FROM contacts WHERE account_id = ? AND id = ?)  AS contactUnread`,
      [accountId, threadId, accountId, String(thread.contact_id)],
    );
    emitUnreadChanged({
      contactId: String(thread.contact_id),
      threadId,
      threadUnread: fresh?.threadUnread ?? 0,
      contactUnread: fresh?.contactUnread ?? 0,
    });
  }
  // Make attachments + inline cid images load in zero-state: the messageDTO URLs
  // point at the server (404s here), so swap them for blob URLs via the relay.
  // Display calls only — warm/commit (resolveBlobs=false) skip it entirely (see the
  // param note): the resolve does IMAP fetches + a blob revoke that would be pure
  // waste for a discarded result and could revoke the on-screen thread's blobs.
  if (resolveBlobs) {
    await resolveAttachmentBlobs(
      resp.messages ?? [],
      resp.rawMessages ?? [],
      (resp.inlineParts as InlinePartPayload[] | undefined) ?? [],
    );
  }
  return {
    thread: resp.thread,
    // The contact is served from OPFS, not from the relay's echo of the row we
    // just shipped it. The relay's getContact only SELECTs `c.* + custom_name`
    // against a :memory: DB holding this one thread — so everything derived from
    // the wider mailbox or from local-only state (canUnsubscribe, unsubscribedAt,
    // muted/pinned/archived) comes back false, and the chat screen concludes the
    // sender is an ordinary person. The local row is a strict superset of the
    // echo; the echo is only a fallback for a thread whose contact isn't in OPFS.
    contact: contact ? toContactDTO(contact) : (resp.contact ?? null),
    messages: resp.messages,
    bodiesError: resp.bodiesError,
  };
}

// How many attachment parts to pull through the relay at once. Each relay-
// attachment call opens a fresh IMAP connection, so an unbounded fan-out on a
// thread full of images could trip the provider's simultaneous-connection cap
// (Gmail ~15). A small pool keeps it fast without flooding upstream.
// Kept low on purpose: each concurrent fetch opens its OWN IMAP connection (the
// relay-attachment path isn't serialized by the per-account lock), and when the
// provider throttles the server's IP a fresh LOGIN can cost 8–20s — so a wide
// fan-out becomes many slow parallel logins that deepen the throttle. 2 keeps inline
// images flowing without piling on connections.
const ATTACHMENT_FETCH_CONCURRENCY = 2;

// Inline image bytes the relay already downloaded while fetching bodies and shipped
// in the relay-thread response — keyed to a message + simpleParser part index.
interface InlinePartPayload {
  messageId: string;
  index: number;
  contentType: string | null;
  dataBase64: string;
}

// Rewrite each message's attachment-chip URLs and inline `cid:` image URLs (in
// body_html) from the server `/api/messages/{id}/attachments/{i}` form to blob URLs.
// Inline images the relay ALREADY downloaded while fetching bodies arrive in
// `inlineParts` and become blobs locally — no round-trip. Anything else (attachment
// chips, or inline parts dropped over the relay's ship budget) is pulled through the
// relay (which reads the part from IMAP) via a bounded pool, so a thread with many
// parts doesn't open dozens of IMAP connections at once.
//
// Blob-URL lifecycle: each inline image / attachment chip is a full decoded part
// held in memory behind an object URL. Without revocation, every thread open would
// leak the previous thread's parts until a full reload — unbounded growth in a long
// SPA session. We keep only the MOST-RECENTLY-resolved set alive (the chat pane
// shows one thread at a time) and revoke the prior set once the new one is applied.
let priorBlobUrls: string[] = [];
async function resolveAttachmentBlobs(
  messages: MessageDTO[],
  raw: Row[],
  inlineParts: InlinePartPayload[] = [],
): Promise<void> {
  const byId = new Map<string, Row>(raw.map((r) => [String(r.id), r]));
  const blobByMsg = new Map<string, Map<number, string>>();
  const createdUrls: string[] = [];

  // Inline bytes the relay already had → blob URLs directly, no IMAP round-trip.
  // These cover the cid: images embedded in the body (the common, costly case).
  for (const p of inlineParts) {
    try {
      const bin = atob(p.dataBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: p.contentType || "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      let perMsg = blobByMsg.get(p.messageId);
      if (!perMsg) blobByMsg.set(p.messageId, (perMsg = new Map()));
      perMsg.set(p.index, url);
      createdUrls.push(url);
    } catch {
      /* a malformed part just falls through to the lazy fetch below */
    }
  }

  // Plan every REMAINING (message, part-index) fetch — skipping any index already
  // satisfied by an inline part above — so they share one pool.
  interface Task { m: MessageDTO; mailbox: string; uid: number; idx: number }
  const tasks: Task[] = [];
  for (const m of messages) {
    const row = byId.get(m.id);
    const mailbox = row ? String(row.mailbox ?? "") : "";
    const uid = row ? Number(row.imap_uid ?? 0) : 0;
    if (!mailbox || !uid) continue;
    const provided = blobByMsg.get(m.id);

    // Attachment CHIPS (incl. audio): defer to an on-demand fetch — stamp IMAP
    // coordinates and let the chip (on click) / AudioPlayer (on mount) pull the bytes
    // through the relay. Audio used to resolve eagerly here, but its blob URL got
    // revoked by the periodic poll's re-resolve (preload="none" hadn't loaded it yet);
    // the player now owns its own blob, revoked on unmount.
    for (const a of m.attachments ?? []) {
      a.mailbox = mailbox;
      a.imapUid = uid;
    }

    const indices = new Set<number>();
    // Inline cid: images embedded in the body must render, so resolve them eagerly
    // (most arrive pre-supplied via inlineParts above and are skipped here).
    const urlRe = new RegExp(`/api/messages/${m.id}/attachments/(\\d+)`, "g");
    const html = m.bodyHtml ?? "";
    let mm: RegExpExecArray | null;
    while ((mm = urlRe.exec(html))) {
      const idx = Number(mm[1]);
      if (!provided?.has(idx)) indices.add(idx);
    }
    if (!indices.size) continue;

    if (!blobByMsg.has(m.id)) blobByMsg.set(m.id, new Map());
    for (const idx of indices) tasks.push({ m, mailbox, uid, idx });
  }

  // Bounded-concurrency worker pool over whatever still needs an IMAP fetch.
  if (tasks.length) {
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < tasks.length) {
        const t = tasks[next++];
        try {
          const f = await fetchAttachmentBlob(t.mailbox, t.uid, t.idx);
          if (f) {
            blobByMsg.get(t.m.id)?.set(t.idx, f.url);
            createdUrls.push(f.url);
          }
        } catch {
          /* leave the URL as-is on failure */
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(ATTACHMENT_FETCH_CONCURRENCY, tasks.length) }, worker),
    );
  }

  // Apply the resolved blob URLs (inline-provided + fetched) onto each message's
  // chips + inline images.
  for (const m of messages) {
    const blobByIdx = blobByMsg.get(m.id);
    if (!blobByIdx || !blobByIdx.size) continue;
    for (const a of m.attachments ?? []) {
      const b = blobByIdx.get(a.index);
      if (b) a.url = b;
    }
    if (m.bodyHtml) {
      m.bodyHtml = m.bodyHtml.replace(
        new RegExp(`/api/messages/${m.id}/attachments/(\\d+)(\\?inline=1)?`, "g"),
        (full, idx) => blobByIdx.get(Number(idx)) ?? full,
      );
    }
  }

  // The new thread's blobs are now wired into the DTOs; release the previous
  // thread's and track the new set (provided + fetched both included).
  for (const u of priorBlobUrls) URL.revokeObjectURL(u);
  priorBlobUrls = createdUrls;
}
