// The 🟡 local layer, as data that can travel between a person's own devices.
//
// WHAT THIS LAYER IS. Everything the user decided ON TOP of their mail: the name
// they gave a person, which conversations are pinned, muted, archived or
// snoozed, who is a silent member of a thread, which messages they deleted. None
// of it exists in the mailbox — it is the part of the app that is theirs rather
// than their provider's — and so, with no server, it has until now lived on
// exactly one device and died with it.
//
// WHY A SERVER IS NOT THE ANSWER, and what is. The whole architecture rests on
// the server storing nothing of anyone's mail. This layer is ABOUT their mail —
// the names of their correspondents, the subjects they renamed — so putting it
// on a server would give back the thing the design exists to avoid. The mailbox
// is the one place that already syncs between the user's devices, that they
// already trust with this exact material, and that costs nothing to use. So the
// layer travels as mail, in a folder of its own, in the user's own account.
//
// ──────────────────────────────────────────────────────────────────────────────
// THE KEYS ARE PROPERTIES OF THE MAIL, NEVER OF A DEVICE.
//
// Local contact and thread ids are `stableId(accountId, …)`, and `accountId` is a
// `randomUUID()` minted per database — so the SAME mailbox has different ids on
// a phone and on a laptop. A record keyed by one would be meaningless to the
// other. These keys are therefore built from what the mail itself carries: a
// correspondent's address, a thread's key (which is derived from Message-ID
// headers), a message's Message-ID. Those are identical everywhere, including on
// a device that has not synced the conversation yet.
// ──────────────────────────────────────────────────────────────────────────────

import { normalizeEmail } from "../utils";

/**
 * The folder the layer lives in, as path SEGMENTS.
 *
 * Joined with whatever hierarchy delimiter the server reports — "/" on Gmail,
 * "." on a Maildir++ server, and others besides. Hard-coding a slash would
 * create a single flat folder literally named "DumbEmail/State" on half of them.
 */
export const STATE_FOLDER = ["DumbEmail", "State"] as const;

/**
 * The domain in every state message's Message-ID.
 *
 * THIS IS HOW THE APP KNOWS NOT TO SHOW THEM AS MAIL, and it has to exist
 * because on Gmail there is nowhere to hide. Gmail syncs All Mail, and All Mail
 * contains every label — so a message put in this folder is also, unavoidably,
 * in the stream the chat screens are built from. It has to be recognised and
 * dropped the same way a read receipt is: machinery, never a bubble.
 *
 * Recognised by Message-ID rather than by subject or sender because the envelope
 * already carries it (so the check costs nothing extra) and because `.invalid`
 * is reserved by RFC 2606 — no real mail can ever collide with it, which a
 * subject prefix could.
 */
export const STATE_MESSAGE_DOMAIN = "state.dumbemail.invalid";

/** Is this message one of ours, rather than something to show the user? */
export function isStateMessage(messageId: string | null | undefined): boolean {
  return !!messageId && messageId.includes(`@${STATE_MESSAGE_DOMAIN}`);
}

export type StateKey = string;

export function contactKey(email: string): StateKey {
  return `contact:${normalizeEmail(email)}`;
}
export function threadKey(threadKeyValue: string): StateKey {
  return `thread:${threadKeyValue}`;
}
export function messageKey(messageId: string): StateKey {
  return `message:${messageId}`;
}

/** A value a field can hold. `null` means "cleared" — which is distinct from
 *  "never set", and has to be, or un-pinning could not travel. */
export type StateValue = string | number | boolean | null;

/**
 * One decision, at one moment, on one device.
 *
 * Deliberately an OPERATION rather than a snapshot of the whole layer. Two
 * devices that each change one different thing must both win; a document
 * replaced wholesale makes the later writer erase the other's change without
 * either of them ever seeing a conflict.
 */
export interface StateOp {
  /** Natural key — see the note above. */
  k: StateKey;
  /** Field name, e.g. "pinned", "custom_name". */
  f: string;
  /** New value. */
  v: StateValue;
  /** When the user did it, ms since the epoch. */
  t: number;
  /** Which device, used only to break a tie at the same millisecond. */
  d: string;
}

/** The merged view: key → field → value. */
export type StateView = Map<StateKey, Map<string, StateValue>>;

interface Winner {
  v: StateValue;
  t: number;
  d: string;
}

/**
 * Does `a` beat `b`?
 *
 * Last write wins, PER FIELD. Wall-clock time across devices is not a real
 * ordering — two phones disagree by seconds, and a traveller's laptop by hours —
 * so this is a pragmatic answer rather than a correct one. It is the right
 * trade here: the writers are one person who is not editing the same field on
 * two devices in the same second, and the cost of being wrong is a pin in the
 * wrong state, which they can see and change. A vector clock would be correct,
 * and would be a lot of machinery to defend a pin.
 *
 * The device id breaks an exact tie so that every device folds the same log into
 * the same answer — without it two devices could disagree for ever, each
 * convinced it had merged correctly.
 */
function beats(a: { t: number; d: string }, b: { t: number; d: string }): boolean {
  if (a.t !== b.t) return a.t > b.t;
  return a.d > b.d;
}

/** Fold a log into the current view. Order-independent by construction. */
export function mergeOps(ops: Iterable<StateOp>): StateView {
  const winners = new Map<StateKey, Map<string, Winner>>();
  for (const op of ops) {
    if (!op || typeof op.k !== "string" || typeof op.f !== "string") continue;
    let fields = winners.get(op.k);
    if (!fields) winners.set(op.k, (fields = new Map()));
    const held = fields.get(op.f);
    if (!held || beats(op, held)) fields.set(op.f, { v: op.v, t: op.t, d: op.d });
  }

  const view: StateView = new Map();
  for (const [key, fields] of winners) {
    const out = new Map<string, StateValue>();
    for (const [field, w] of fields) out.set(field, w.v);
    view.set(key, out);
  }
  return view;
}

/**
 * The shortest log that produces the same view.
 *
 * This is what compaction writes: one op per field, carrying the winning value
 * and ITS original timestamp — not the time of compaction. Re-stamping would
 * make a compacted device's stale value beat a newer change that was still in
 * flight from another device, which is the one way a merge like this can lose
 * data that it had already correctly resolved.
 */
export function compact(ops: Iterable<StateOp>): StateOp[] {
  const winners = new Map<StateKey, Map<string, StateOp>>();
  for (const op of ops) {
    if (!op || typeof op.k !== "string" || typeof op.f !== "string") continue;
    let fields = winners.get(op.k);
    if (!fields) winners.set(op.k, (fields = new Map()));
    const held = fields.get(op.f);
    if (!held || beats(op, held)) fields.set(op.f, op);
  }
  const out: StateOp[] = [];
  for (const fields of winners.values()) for (const op of fields.values()) out.push(op);
  // Stable order so two devices compacting the same log produce the same bytes.
  out.sort((a, b) => (a.k === b.k ? a.f.localeCompare(b.f) : a.k.localeCompare(b.k)));
  return out;
}

/** The on-the-wire document. A version, because this travels in the user's
 *  mailbox and will outlive several versions of the app that wrote it. */
export interface StateDoc {
  v: 1;
  ops: StateOp[];
}

/**
 * The line that separates the explanation from the data.
 *
 * The record is a plain-text message whose body is READ BY A PERSON FIRST and
 * by the app second. That order is the point: this folder sits in the user's own
 * mailbox, where they will meet it in Gmail as an unfamiliar label full of
 * unfamiliar messages — and an opaque message is a message you delete. A blob of
 * JSON explains nothing; a few sentences that say what this is and what deleting
 * it costs are the only warning that reaches the moment the decision is made.
 *
 * One marker line rather than a multipart message, because the reader then has
 * no boundary parsing to get wrong, and the human half stays readable in every
 * mail client without one of them deciding to show the JSON instead.
 */
export const DATA_MARKER = "----- DumbEmail data below. Do not edit. -----";

/**
 * What a person sees when they open one of these.
 *
 * Hebrew and English as separate paragraphs, never mixed in one sentence —
 * plain-text mail gives no control over bidi, so an inlined English run inside a
 * Hebrew line is exactly the tear the app's own rule forbids.
 */
const EXPLANATION = [
  "ההודעה הזאת נוצרה על ידי אפליקציית הדואר שלך, והיא לא נשלחה לאף אחד.",
  "היא שומרת את ההגדרות שלך: שמות שנתת לאנשים, שיחות שנעצו, השתקות ומחיקות.",
  "כך ההגדרות עוברות בין המכשירים שלך בלי שאף שרת יחזיק אותן.",
  "",
  "מחיקת התיקייה הזאת תמחק את ההגדרות האלה. הדואר עצמו לא ייפגע.",
  "",
  "This message was created by your mail app and was never sent to anyone.",
  "It stores your settings: the names you gave people, pinned conversations,",
  "mutes and deletions, so they can travel between your own devices without",
  "any server holding them.",
  "",
  "Deleting this folder deletes those settings. Your mail itself is untouched.",
];

/** Mail line endings. */
const CRLF = "\r\n";

/** The body of a record: the explanation, the marker, then the data. */
export function encodeDoc(ops: StateOp[]): string {
  return [
    ...EXPLANATION,
    "",
    DATA_MARKER,
    JSON.stringify({ v: 1, ops } satisfies StateDoc),
  ].join(CRLF);
}

/**
 * Read a document written by any version of the app, or by something else
 * entirely.
 *
 * This folder lives in the user's real mailbox, where anything can appear: a
 * client that syncs it oddly, a filter that drops a message in, a future version
 * of this app. A reader that throws on the unexpected would strand the whole
 * layer, so anything unreadable is skipped and the rest still merges.
 */
export function decodeDoc(text: string): StateOp[] {
  // Everything after the FIRST marker is the data.
  //
  // First, not last: the explanation above it is fixed text that never contains
  // the marker, but the DATA can — a contact the user named after it, say. With
  // lastIndexOf this split in the middle of its own JSON and dropped the whole
  // batch of settings silently. Found by the self-test, not by reading it.
  //
  // A record written before the explanation existed has no marker at all and is
  // pure JSON, so fall back to the whole body rather than stranding settings the
  // user already has.
  const at = text.indexOf(DATA_MARKER);
  const json = at === -1 ? text : text.slice(at + DATA_MARKER.length);

  let parsed: unknown;
  try {
    parsed = JSON.parse(json.trim());
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const doc = parsed as Partial<StateDoc>;
  if (doc.v !== 1 || !Array.isArray(doc.ops)) return [];
  return doc.ops.filter(isOp);
}

function isOp(x: unknown): x is StateOp {
  if (!x || typeof x !== "object") return false;
  const o = x as Partial<StateOp>;
  return (
    typeof o.k === "string" &&
    o.k.length > 0 &&
    typeof o.f === "string" &&
    o.f.length > 0 &&
    typeof o.t === "number" &&
    Number.isFinite(o.t) &&
    typeof o.d === "string" &&
    (o.v === null ||
      typeof o.v === "string" ||
      typeof o.v === "number" ||
      typeof o.v === "boolean")
  );
}
