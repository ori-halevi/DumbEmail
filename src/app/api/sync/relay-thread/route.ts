import { NextResponse } from "next/server";
// NOTE on Buffer.from() around BLOB columns below: better-sqlite3 returns a
// Buffer, node:sqlite (the Android engine) returns a plain Uint8Array. Only
// Buffer has the base64 encoding, so `.toString("base64")` on the latter
// returns "137,80,78,71…" — a decimal byte list that decodes to nothing. It
// fails quietly: the client's atob throws, the part is skipped, and every
// inline image falls back to a full round trip instead of the cached bytes.
import type { NextRequest } from "next/server";
import { requireActiveAccount } from "@/lib/auth/session";
import { createMemoryDb, runWithDb } from "@/lib/db";
import {
  getContact,
  getThread,
  getThreadMessages,
  getInlineAttachmentsForThread,
} from "@/lib/db/queries";
import { openThread, reconcileSentUids } from "@/lib/imap/sync";
import { contactDTO, messageDTO, threadDTO } from "@/lib/api/serialize";
import { hydrateAccountRow, insertRow, type Row } from "@/lib/imap/relay-hydrate";
import { relayAccount, type ClientCredsPayload } from "@/lib/imap/relay-creds";
import { accountRateLimit } from "@/lib/security/route-limit";

export const runtime = "nodejs";
export const maxDuration = 120;

/**
 * SPIKE (throwaway) — the zero-state path for OPENING a thread.
 *
 * Messages are special: rendering one needs the security-sensitive messageDTO
 * (HTML sanitize + quote split) AND opening a thread may need to fetch missing
 * bodies from IMAP. So instead of replicating that serializer in the browser, the
 * client ships the thread's rows here; the relay hydrates them into a :memory: DB,
 * runs openThread (fetches any missing bodies via IMAP), serializes with the SAME
 * server serializer, and returns the DTOs — plus the raw rows (now with bodies)
 * for the client to persist. The server keeps nothing on disk.
 */
export async function POST(req: NextRequest) {
  const gate = await requireActiveAccount();
  if (gate.error)
    return NextResponse.json({ error: gate.error.message }, { status: gate.error.status });
  const { account } = gate;

  const body = (await req.json().catch(() => ({}))) as {
    threadId?: string;
    withBodies?: boolean;
    // "This thread still holds a sent message with no server UID." The client
    // knows, because the rows are its own; the relay's :memory: DB only knows
    // what this request shipped it.
    reconcileSent?: boolean;
    // Commit "the user actually read this": flip \Seen, recompute the badge, and
    // auto-send any pending MDN. Kept separate from withBodies so a body fetch that
    // the user abandoned mid-load never marks the thread read (see openThread).
    markRead?: boolean;
    contact?: Row | null;
    thread?: Row | null;
    threadState?: Row | null;
    contactState?: Row | null;
    messages?: Row[];
    creds?: ClientCredsPayload;
  };
  const {
    threadId, withBodies, markRead, reconcileSent, contact, thread, threadState, contactState, messages = [],
  } = body;
  if (!threadId || !thread) {
    return NextResponse.json({ error: "threadId/thread required" }, { status: 400 });
  }
  // One real thread never holds thousands of messages; bound the hydration loop so a
  // hostile/buggy client can't pin a core building the :memory: DB, and throttle the
  // IMAP body-fetch per account.
  if (messages.length > 2_000) {
    return NextResponse.json({ error: "too many messages" }, { status: 413 });
  }
  const limited = accountRateLimit(account.id, "thread", { limit: 120, windowMs: 60_000 });
  if (limited) return limited;
  const resolved = relayAccount(account, body.creds);
  if (resolved.res) return resolved.res;
  const acct = resolved.acct;

  const mem = createMemoryDb();
  try {
    hydrateAccountRow(mem, acct);
    if (contact) insertRow(mem, "contacts", contact, account.id);
    insertRow(mem, "threads", thread, account.id);
    // Owner-local thread state so getThread's threadDTO carries silent_bcc back —
    // else the silent-member list is wiped from the UI on every thread open.
    if (threadState) insertRow(mem, "thread_state", threadState, account.id);
    // Owner-local CONTACT state, for the same reason: getContact LEFT JOINs it for
    // the alias, and the client's joined custom_name doesn't survive insertRow (it
    // isn't a `contacts` column) — so without the state row the contactDTO would
    // come back customName:null and the chat header would drop a renamed contact
    // back to their real name on every open.
    if (contactState) insertRow(mem, "contact_state", contactState, account.id);
    for (const m of messages) insertRow(mem, "messages", m, account.id);

    // Fetch any missing bodies from IMAP, and/or commit the read (flip \Seen + MDN)
    // when markRead — the reason this can't be a pure local read. The two are
    // separate calls so an abandoned body load never confirms an unread message.
    let bodiesError = false;
    if (withBodies || markRead) {
      const r = await runWithDb(mem, () =>
        openThread(acct, threadId, { markRead: !!markRead }, req.signal),
      );
      bodiesError = r.bodiesError;
    }
    // Adopt the real Sent-folder UID for any still-uid-0 sent message, so its
    // attachments and inline images become fetchable at all.
    //
    // This used to ride along with the body fetch, which looked like the same
    // thing and is not: a conversation whose bodies are already cached opens
    // WITHOUT asking for bodies, so the reconcile never ran there — and a file
    // you had sent stayed reachable only from the in-memory blob cache, i.e.
    // until the app was closed. After that the chip was still on screen and
    // nothing behind it answered.
    //
    // It is still kept off the cheap metadata preload (which warms many chats at
    // once; opening IMAP there churns connections and can starve attachment
    // fetches) — the client asks for it explicitly, and only when it is holding
    // a sent message that has no UID yet.
    if (withBodies || markRead || reconcileSent) {
      await runWithDb(mem, () => reconcileSentUids(acct, threadId, req.signal));
    }

    // Read back + serialize with the real server serializer (inside the scope so
    // the queries hit the :memory: DB).
    const { freshThread, contactRow, msgs, inlineRows } = runWithDb(mem, () => {
      const ft = getThread(account.id, threadId);
      const cr = ft ? getContact(account.id, ft.contact_id) : undefined;
      const ms = getThreadMessages(account.id, threadId);
      // Only when we actually fetched bodies are there freshly-downloaded inline
      // bytes to ship; the metadata-only preloads (withBodies=false) skip this.
      const inl = withBodies || markRead ? getInlineAttachmentsForThread(account.id, threadId) : [];
      return { freshThread: ft, contactRow: cr, msgs: ms, inlineRows: inl };
    });
    if (!freshThread) {
      return NextResponse.json({ error: "thread not found" }, { status: 404 });
    }

    // Inline image bytes we ALREADY downloaded while fetching bodies — shipped so
    // the client renders cid: images without a second IMAP round-trip per part (that
    // trip re-pays the full ~1s connect + mailbox-SELECT). Bounded so a thread full
    // of large embedded images can't bloat the response; anything past the budget is
    // dropped and the client's lazy per-part fetch (unchanged) covers it.
    const INLINE_BUDGET = 8 * 1024 * 1024;
    const inlineParts: {
      messageId: string;
      index: number;
      contentType: string | null;
      dataBase64: string;
    }[] = [];
    let inlineBytes = 0;
    for (const r of inlineRows) {
      if (!r.data) continue;
      if (inlineBytes + r.data.length > INLINE_BUDGET) continue;
      inlineBytes += r.data.length;
      inlineParts.push({
        messageId: r.message_id,
        index: r.idx,
        contentType: r.content_type,
        dataBase64: Buffer.from(r.data).toString("base64"),
      });
    }
    const messageDTOs = msgs.map(messageDTO);

    return NextResponse.json({
      ok: true,
      thread: threadDTO(freshThread),
      contact: contactRow ? contactDTO(contactRow) : null,
      messages: messageDTOs,
      bodiesError,
      // Inline image bytes (cid:) the relay already had — the client uses these
      // directly instead of a per-part relay-attachment round-trip.
      inlineParts,
      // Raw rows (now with any fetched bodies) so the client can persist them —
      // ids are the client's own (stable), so they upsert in place.
      rawMessages: msgs as unknown as Row[],
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: `relay-thread נכשל: ${msg}` }, { status: 502 });
  } finally {
    mem.close();
  }
}
