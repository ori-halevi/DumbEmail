// Reading and writing the local layer as mail, in the user's own mailbox.
//
// See [./model] for what travels and why the keys are properties of the mail.
// This file is only the IMAP mechanics: where the folder is, how a record is
// written, and how a device catches up with what the others wrote.
//
// It follows the shape the notification watcher already uses, because it is the
// same problem: a cursor the CLIENT keeps, a UID range above it, and an answer
// that never claims to have covered more than it read.
import type { ImapFlow } from "imapflow";
import {
  STATE_FOLDER,
  STATE_MESSAGE_DOMAIN,
  decodeDoc,
  encodeDoc,
  type StateOp,
} from "./model";

/** Enough to keep a device current without ever pulling a whole history. */
const MAX_RECORDS_PER_READ = 200;

/**
 * Where the folder is on THIS server.
 *
 * The hierarchy delimiter is per-server — "/" on Gmail, "." on plenty of
 * others — so it is read from the server rather than assumed. Getting it wrong
 * does not fail loudly: it quietly creates one flat folder whose name contains
 * a slash, and the user sees a strange entry in their mail client.
 */
export async function statePath(client: ImapFlow): Promise<string> {
  const list = await client.list();
  const delimiter = list.find((m) => m.delimiter)?.delimiter || "/";
  return STATE_FOLDER.join(delimiter);
}

/** Make sure the folder exists. Safe to call every time; creating an existing
 *  mailbox is an error we deliberately swallow. */
export async function ensureStateFolder(client: ImapFlow): Promise<string> {
  const path = await statePath(client);
  try {
    await client.mailboxCreate([...STATE_FOLDER]);
  } catch {
    /* already there, or the server will tell us when we open it */
  }
  return path;
}

export interface StateRead {
  ops: StateOp[];
  /** The highest UID actually read. The caller stores it and sends it back as
   *  `since`; like the notification watermark, it must never claim more than
   *  was looked at. */
  highestUid: number;
  uidValidity: string;
  /** How many records are in the folder, so the caller can decide to compact. */
  total: number;
}

/** Everything written since `since`, by any device including this one. */
export async function readStateSince(client: ImapFlow, since: number): Promise<StateRead> {
  const path = await ensureStateFolder(client);
  const mailbox = await client.mailboxOpen(path);
  const uidValidity = String(mailbox.uidValidity ?? "");
  const empty: StateRead = {
    ops: [],
    highestUid: Math.max(since, (mailbox.uidNext ?? 1) - 1),
    uidValidity,
    total: mailbox.exists ?? 0,
  };
  if (!mailbox.exists) return empty;

  const found = await client.search({ uid: `${since + 1}:*` }, { uid: true });
  // `N:*` returns the last message even when its UID is below N, so the range
  // alone is not a filter.
  const fresh = (found || []).filter((u) => u > since).sort((a, b) => a - b);
  if (fresh.length === 0) return empty;

  // Oldest first, and bounded. Unlike new mail — where the newest matters most —
  // every record here must eventually be read, so truncation takes the OLDEST
  // and the cursor stops there; the rest arrive on the next pass.
  const wanted = fresh.slice(0, MAX_RECORDS_PER_READ);
  const ops: StateOp[] = [];
  let highestUid = since;
  try {
    for await (const msg of client.fetch(
      wanted.join(","),
      { uid: true, source: true },
      { uid: true },
    )) {
      const text = msg.source?.toString("utf8") ?? "";
      // The body is everything after the header block. A record we cannot read
      // is skipped rather than fatal — this folder is in a real mailbox, where
      // anything can turn up.
      const body = text.slice(text.search(/\r?\n\r?\n/) + 1).trim();
      ops.push(...decodeDoc(body));
      if (msg.uid && msg.uid > highestUid) highestUid = msg.uid;
    }
  } catch {
    /* dropped mid-fetch: keep what we have, and the cursor with it */
  }
  return { ops, highestUid, uidValidity, total: mailbox.exists ?? 0 };
}

/** Write one record. Returns false if the server refused it. */
export async function appendState(
  client: ImapFlow,
  accountEmail: string,
  ops: StateOp[],
): Promise<boolean> {
  if (ops.length === 0) return true;
  const path = await ensureStateFolder(client);
  try {
    // \Seen from the moment it lands: this is not something to be unread about,
    // and an unread count in the user's other mail client would be a puzzle.
    await client.append(path, buildRecord(accountEmail, ops), ["\\Seen"]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Replace the whole folder with one record that means the same thing.
 *
 * The log grows by one message per batch of changes for ever, so something has
 * to fold it up. The ORDER here is the important part: write the snapshot
 * first, and only delete the originals once it is safely on the server. The
 * reverse — tidy up, then write — turns any failure in between into the loss of
 * every name the user has ever given anyone.
 *
 * Note this is still not atomic against another device writing at the same
 * moment. That record simply survives with a higher UID and merges on top,
 * which is the correct outcome: the merge is order-independent.
 */
export async function compactFolder(
  client: ImapFlow,
  accountEmail: string,
  compacted: StateOp[],
): Promise<boolean> {
  const path = await ensureStateFolder(client);
  const mailbox = await client.mailboxOpen(path);
  if (!mailbox.exists) return true;

  // Everything present right now. Anything that arrives after this search keeps
  // a higher UID and is deliberately left alone.
  const existing = await client.search({ all: true }, { uid: true });
  if (!existing || existing.length === 0) return true;

  if (!(await appendState(client, accountEmail, compacted))) return false;

  try {
    // MOVED TO TRASH, not just removed from the folder.
    //
    // On Gmail a folder is a label, and un-labelling leaves the message in All
    // Mail — verified against a real mailbox. So the plain delete that looks
    // right here would compact the folder while the records piled up invisibly
    // in the user's archive for ever, spending their quota on data the app
    // itself refuses to read. Trash is the honest destination, and it is where
    // this app already sends anything the user deletes.
    const trash = await findTrash(client);
    if (trash) await client.messageMove(existing, trash, { uid: true });
    else await client.messageDelete(existing, { uid: true });
    return true;
  } catch {
    // The snapshot is written, so nothing is lost — the folder is just longer
    // than it needs to be, and the next compaction will try again.
    return false;
  }
}

/** The mailbox's Trash, by IMAP special-use with name fallbacks. Mirrors
 *  findTrashMailbox in imap/sync.ts, which is not exported. */
async function findTrash(client: ImapFlow): Promise<string | null> {
  const list = await client.list();
  return (
    list.find((m) => m.specialUse === "\\Trash")?.path ??
    list.find((m) => /trash|bin|deleted/i.test(m.path))?.path ??
    null
  );
}

/** A minimal, valid RFC 5322 message carrying the record as its body. */
function buildRecord(accountEmail: string, ops: StateOp[]): string {
  const body = encodeDoc(ops);
  const id = `<${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 10)}@${STATE_MESSAGE_DOMAIN}>`;
  return [
    `From: DumbEmail <${accountEmail}>`,
    `To: DumbEmail <${accountEmail}>`,
    // Dated and titled so that a person who opens this folder in their own mail
    // client — which they can, and should be able to — sees something that
    // explains itself rather than an unexplained blob.
    `Subject: DumbEmail settings (${ops.length} change${ops.length === 1 ? "" : "s"})`,
    `Date: ${new Date().toUTCString()}`,
    // The marker the sync reads to know this is machinery and not a message.
    // See isStateMessage; the domain is RFC 2606 reserved.
    `Message-ID: ${id}`,
    "MIME-Version: 1.0",
    "Content-Type: application/json; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    body,
  ].join("\r\n");
}
