// The 🟡 local layer, on the client: recording a decision, carrying it to the
// user's mailbox, and merging in what their other devices decided.
//
// See [@/lib/state-sync/model] for the format and why the keys are properties of
// the mail. This file is the local half: where a decision is written, what is
// sent, and how the merged result reaches the tables the screens read.
//
// THREE PLACES, ON PURPOSE:
//
//   local_state   the merged truth — every decision, from any device
//   state_outbox  what this device has decided but not yet sent
//   contact_state / thread_state / deleted_messages
//                 a PROJECTION of local_state, which is what every screen reads
//
// The projection is the part that is easy to think is redundant. It is what
// lets a decision about a conversation this device has not synced yet survive:
// the record is kept in local_state regardless, and lands the moment the row
// appears. Collapsing the two would mean silently discarding anything that
// arrived before the mail it refers to — which, on a new device, is everything.
"use client";

import { clientAll, clientBatch, type BatchStep } from "./db/client-db";
import { getActiveAccountId } from "./db/reads";
import { relayPost } from "./relay";
import {
  compact,
  contactKey,
  messageKey,
  threadKey,
  mergeOps,
  type StateOp,
  type StateValue,
} from "../state-sync/model";

/** This device, for breaking an exact timestamp tie. Stable for the install. */
const DEVICE_KEY = "de_device_id";

export function deviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID().slice(0, 8)
          : Math.random().toString(36).slice(2, 10);
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    // Storage unavailable: a per-session id still orders this session's own
    // writes correctly, which is all a tie-break needs.
    return "anon";
  }
}

/**
 * The cursor's name in sync_state.
 *
 * A LOGICAL name, not the server's path — that path depends on the hierarchy
 * delimiter, which differs per server, so keying the cursor by it would reset
 * every device that talked to a provider with a different one.
 */
const STATE_CURSOR = "__state__";

export { contactKey, messageKey, threadKey };

/**
 * Record one decision.
 *
 * Writes the merged truth and the outbox together, so a change can never be
 * applied locally but forgotten on the way out — which would leave this device
 * quietly disagreeing with every other one, for ever.
 */
export async function recordStateOp(
  key: string,
  field: string,
  value: StateValue,
): Promise<void> {
  const accountId = await getActiveAccountId();
  if (!accountId) return;
  const op = { k: key, f: field, v: value, t: Date.now(), d: deviceId() };
  await clientBatch([writeStep("local_state", accountId, op), writeStep("state_outbox", accountId, op)]);
}

function writeStep(table: string, accountId: string, op: StateOp): BatchStep {
  return {
    sql: `INSERT INTO ${table} (account_id, key, field, value, ts, device)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(account_id, key, field) DO UPDATE SET
            value = excluded.value, ts = excluded.ts, device = excluded.device
          -- Last write wins, and an older one must never overwrite a newer:
          -- a reply from the mailbox can arrive after a local change was made.
          WHERE excluded.ts > ${table}.ts
             OR (excluded.ts = ${table}.ts AND excluded.device > ${table}.device)`,
    params: [accountId, op.k, op.f, JSON.stringify(op.v), op.t, op.d],
  };
}

/**
 * Record a decision about a contact, by its LOCAL id.
 *
 * The caller has a local id because that is what the screens hold; this turns it
 * into the address, which is what the other devices will recognise. If the row
 * has gone the decision is dropped rather than recorded under a key that means
 * nothing — there is no correspondent to have decided anything about.
 *
 * Field names are the contact_state COLUMN names on purpose: the projection
 * writes them straight back, so one vocabulary travels end to end instead of a
 * mapping table that can drift.
 */
export async function recordContactState(
  accountId: string,
  contactId: string,
  fields: Record<string, StateValue>,
): Promise<void> {
  const rows = await clientAll<{ email: string }>(
    `SELECT email FROM contacts WHERE account_id = ? AND id = ? LIMIT 1`,
    [accountId, contactId],
  );
  if (!rows[0]?.email) return;
  await recordFields(accountId, contactKey(rows[0].email), fields);
}

/** The same for a conversation, keyed by its thread key. */
export async function recordThreadState(
  accountId: string,
  threadId: string,
  fields: Record<string, StateValue>,
): Promise<void> {
  const rows = await clientAll<{ thread_key: string }>(
    `SELECT thread_key FROM threads WHERE account_id = ? AND id = ? LIMIT 1`,
    [accountId, threadId],
  );
  if (!rows[0]?.thread_key) return;
  await recordFields(accountId, threadKey(rows[0].thread_key), fields);
}

/**
 * Record that messages were deleted.
 *
 * Keyed by Message-ID, which needs no lookup and works for a message another
 * device deleted before this one ever saw it — which is the whole point of a
 * tombstone: without it the next sync would cheerfully bring the message back.
 */
export async function recordDeletedMessages(
  accountId: string,
  messageIds: string[],
  deletedAt: number,
): Promise<void> {
  for (const id of messageIds) {
    if (!id) continue;
    await recordFields(accountId, messageKey(id), { deleted: true, deleted_at: deletedAt });
  }
}

async function recordFields(
  accountId: string,
  key: string,
  fields: Record<string, StateValue>,
): Promise<void> {
  const entries = Object.entries(fields);
  if (entries.length === 0) return;
  const now = Date.now();
  const device = deviceId();
  const steps: BatchStep[] = [];
  for (const [field, value] of entries) {
    const op: StateOp = { k: key, f: field, v: value, t: now, d: device };
    steps.push(writeStep("local_state", accountId, op));
    steps.push(writeStep("state_outbox", accountId, op));
  }
  await clientBatch(steps);
}

interface Cursor {
  since: number;
  uidValidity: string;
}

async function readCursor(accountId: string): Promise<Cursor> {
  const rows = await clientAll<{ highest_uid: number; uid_validity: number | null }>(
    `SELECT highest_uid, uid_validity FROM sync_state WHERE account_id = ? AND mailbox = ?`,
    [accountId, STATE_CURSOR],
  );
  return { since: rows[0]?.highest_uid ?? 0, uidValidity: String(rows[0]?.uid_validity ?? "") };
}

/**
 * Push what this device decided, pull what the others decided, merge, project.
 *
 * Returns quietly on any failure. This layer is a convenience sitting beside the
 * mail; it must never be the reason a sync fails.
 */
export async function syncLocalState(): Promise<void> {
  const accountId = await getActiveAccountId();
  if (!accountId) return;

  const outbox = await clientAll<StateRow>(
    `SELECT key, field, value, ts, device FROM state_outbox WHERE account_id = ?`,
    [accountId],
  );
  const cursor = await readCursor(accountId);

  // The whole layer, sent ONLY as a restore hint: the relay writes it back when
  // it finds the folder empty, which means the folder was deleted or has never
  // existed. Sending it every time would be a lot of bytes for nothing.
  const everything = await clientAll<StateRow>(
    `SELECT key, field, value, ts, device FROM local_state WHERE account_id = ?`,
    [accountId],
  );

  let answer: StateAnswer | null = null;
  try {
    answer = await relayPost<StateAnswer>("/api/sync/relay-state", {
      since: cursor.since,
      uidValidity: cursor.uidValidity,
      ops: outbox.map(toOp),
      snapshot: everything.length ? compact(everything.map(toOp)) : [],
    });
  } catch {
    return; // offline, throttled, or the folder is unreachable — try next sync
  }
  if (!answer) return;

  const steps: BatchStep[] = [];

  // The folder was rebuilt (a different UIDVALIDITY), so the UIDs we were
  // counting refer to messages that no longer exist. Start reading it again from
  // the beginning rather than from a cursor that now means nothing.
  const rebuilt = cursor.uidValidity !== "" && answer.uidValidity !== cursor.uidValidity;
  const since = rebuilt ? 0 : answer.highestUid;

  for (const op of answer.ops ?? []) {
    steps.push(writeStep("local_state", accountId, op));
  }

  // Clear only what we actually sent. A decision made DURING the round trip has
  // a newer timestamp and must stay in the outbox.
  for (const row of outbox) {
    steps.push({
      sql: `DELETE FROM state_outbox WHERE account_id = ? AND key = ? AND field = ? AND ts <= ?`,
      params: [accountId, row.key, row.field, row.ts],
    });
  }

  steps.push({
    sql: `INSERT INTO sync_state (account_id, mailbox, highest_uid, uid_validity, last_sync_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(account_id, mailbox) DO UPDATE SET
            highest_uid = excluded.highest_uid,
            uid_validity = excluded.uid_validity,
            last_sync_at = excluded.last_sync_at`,
    params: [accountId, STATE_CURSOR, since, Number(answer.uidValidity) || null, Date.now()],
  });

  if (steps.length) await clientBatch(steps);
  await projectLocalState(accountId);
}

interface StateRow {
  key: string;
  field: string;
  value: string | null;
  ts: number;
  device: string;
}

interface StateAnswer {
  ops?: StateOp[];
  highestUid: number;
  uidValidity: string;
  total: number;
}

function toOp(r: StateRow): StateOp {
  let v: StateValue = null;
  try {
    v = r.value === null ? null : JSON.parse(r.value);
  } catch {
    v = null;
  }
  return { k: r.key, f: r.field, v, t: r.ts, d: r.device };
}

/** Fields that belong to each table, so an unknown one from a newer version of
 *  the app is ignored rather than turned into invalid SQL. */
const CONTACT_FIELDS = ["pinned", "muted", "archived", "snoozed_until", "custom_name", "unsubscribed_at"];
const THREAD_FIELDS = ["pinned", "muted", "archived", "snoozed_until", "custom_name", "silent_bcc"];

/**
 * Apply the merged layer to the tables the screens actually read.
 *
 * Re-run after every sync, for the same reason the aggregates are: rows arrive
 * later than the decisions about them. A record for a conversation that had not
 * synced yet does nothing on the first pass and lands on a later one, without
 * anybody having to notice that it was waiting.
 */
export async function projectLocalState(accountId: string): Promise<void> {
  const rows = await clientAll<StateRow>(
    `SELECT key, field, value, ts, device FROM local_state WHERE account_id = ?`,
    [accountId],
  );
  if (rows.length === 0) return;

  const view = mergeOps(rows.map(toOp));
  const steps: BatchStep[] = [];

  for (const [key, fields] of view) {
    const [kind, ...rest] = key.split(":");
    const natural = rest.join(":");
    if (kind === "contact") {
      // Addresses are compared case-insensitively; contactKey already
      // normalised this one, and LOWER() covers however the row was stored.
      steps.push(...projectRow("contact_state", "contact_id", CONTACT_FIELDS, accountId, fields,
        `SELECT id FROM contacts WHERE account_id = ? AND LOWER(email) = ?`, natural.toLowerCase()));
    } else if (kind === "thread") {
      // A thread key is NOT an address: it is "mid:<Message-ID>", and a
      // Message-ID is case-sensitive. Lowercasing it here would quietly match
      // nothing, so every pin and rename on a conversation would vanish.
      steps.push(...projectRow("thread_state", "thread_id", THREAD_FIELDS, accountId, fields,
        `SELECT id FROM threads WHERE account_id = ? AND thread_key = ?`, natural));
    } else if (kind === "message" && fields.get("deleted") === true) {
      // A tombstone needs no lookup: deleted_messages is keyed by Message-ID,
      // which IS the natural key. It also has to work for a message this device
      // has never seen, so that re-syncing cannot resurrect it.
      steps.push({
        sql: `INSERT INTO deleted_messages (account_id, message_id, deleted_at)
              VALUES (?, ?, ?) ON CONFLICT(account_id, message_id) DO NOTHING`,
        params: [accountId, natural, Number(fields.get("deleted_at")) || Date.now()],
      });
    }
  }

  if (steps.length) await clientBatch(steps);
}

/** One upsert into contact_state/thread_state, via a sub-select that resolves
 *  the natural key to this device's local id. Produces nothing when the row is
 *  not here yet, which is the point. */
function projectRow(
  table: string,
  idColumn: string,
  allowed: string[],
  accountId: string,
  fields: Map<string, StateValue>,
  lookup: string,
  /** Already in whatever form the lookup column holds. */
  lookupValue: string,
): BatchStep[] {
  const cols: string[] = [];
  const values: StateValue[] = [];
  for (const [field, value] of fields) {
    if (!allowed.includes(field)) continue;
    cols.push(field);
    values.push(typeof value === "boolean" ? (value ? 1 : 0) : value);
  }
  if (cols.length === 0) return [];

  const assignments = cols.map((c) => `${c} = excluded.${c}`).join(", ");
  const placeholders = cols.map(() => "?").join(", ");
  return [
    {
      sql: `INSERT INTO ${table} (account_id, ${idColumn}, ${cols.join(", ")})
            SELECT ?, id, ${placeholders} FROM (${lookup})
            -- WHERE true is REQUIRED, not decoration: in an INSERT…SELECT,
            -- SQLite cannot tell whether ON CONFLICT belongs to the select or to
            -- the upsert, and refuses to parse it without something to end the
            -- select on. Caught by running the real statement, not by reading it.
            WHERE true
            ON CONFLICT(account_id, ${idColumn}) DO UPDATE SET ${assignments}`,
      params: [accountId, ...values, accountId, lookupValue],
    },
  ];
}
