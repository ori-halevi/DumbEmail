/* Deterministic self-test of the zero-state CLIENT data layer. Runs the exact SQL
 * the OPFS worker/reads/local-first use against the REAL schema (SCHEMA_SQL +
 * ADDITIVE_COLUMNS) using better-sqlite3 (same SQLite dialect as sqlite-wasm), so
 * column/syntax/FK/upsert bugs surface here instead of only in the browser.
 *
 * Run: npx tsx scripts/zerostate-selftest.ts
 */
import Database from "better-sqlite3";
import { SCHEMA_SQL } from "../src/lib/db/schema";
import { ADDITIVE_COLUMNS } from "../src/lib/db/migrations";
import { stableId as serverStableId, STABLE_ID_LEN } from "../src/lib/sync/stable-id";
import { createMemoryDb, runWithDb } from "../src/lib/db";
import { getMessagesMissingBody, setMessageBody } from "../src/lib/db/queries";
import { toReaderHtml } from "../src/lib/mail/reader";
import { messageDTO } from "../src/lib/api/serialize";
import { formatBytes, makeSnippetFor } from "../src/lib/utils";
import type { MessageRow } from "../src/lib/db/types";
import { sanitizeEmailHtml } from "../src/lib/mail/html";
import { htmlToText, stripThemeColors } from "../src/lib/mail/outgoing";
import { findLinks, firstUrl, linkifyHtml } from "../src/lib/mail/linkify";
import { formatHebrewDateTime } from "../src/lib/mail/hebrew-date";
import { LOCATOR_PARAMS, parseLocator, threadKeyCandidates } from "../src/lib/native/mail-locator";
import { threadKeyFor } from "../src/lib/imap/threading";
import { normalizeLinkUrl } from "../src/components/util/editor-range";
import { he } from "../src/lib/i18n/dictionaries/he";
import { en } from "../src/lib/i18n/dictionaries/en";
import { safeWatermark } from "../src/lib/native/new-mail";
import { dropMuted, isMutedMail } from "../src/lib/state-sync/muted";
import {
  compact,
  contactKey,
  DATA_MARKER,
  decodeDoc,
  encodeDoc,
  mergeOps,
  type StateOp,
} from "../src/lib/state-sync/model";
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import {
  DEFAULT_PREFS,
  DEVICE_PREF_KEYS,
  accountScoped,
  deviceScoped,
  parsePrefsCookie,
  parseRawPrefsCookie,
  prefsForAccountSwitch,
  serializePrefsCookie,
} from "../src/lib/prefs/prefs";

let failures = 0;
const ok = (name: string) => console.log(`  ✓ ${name}`);
const fail = (name: string, e: unknown) => {
  failures++;
  console.log(`  ✗ ${name}\n      ${e instanceof Error ? e.message : String(e)}`);
};
function check(name: string, fn: () => void) {
  try {
    fn();
    ok(name);
  } catch (e) {
    fail(name, e);
  }
}

// ── Build a DB exactly like the worker (FK ON + schema + additive columns) ─────
const db = new Database(":memory:");
db.pragma("foreign_keys = ON");
db.exec(SCHEMA_SQL);
for (const { table, column, decl } of ADDITIVE_COLUMNS) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
}

// ── The worker's upsert (replicated) — ON CONFLICT DO UPDATE, never REPLACE ────
const PRIMARY_KEYS: Record<string, string[]> = {
  accounts: ["id"], contacts: ["id"], threads: ["id"], messages: ["id"],
  attachments: ["id"], sync_state: ["account_id", "mailbox"],
  contact_state: ["account_id", "contact_id"], thread_state: ["account_id", "thread_id"],
  deleted_messages: ["account_id", "message_id"], drafts: ["account_id", "thread_id"],
  avatar_cache: ["email"],
};
function upsert(table: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const pk = PRIMARY_KEYS[table];
  const placeholders = cols.map(() => "?").join(", ");
  let sql = `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`;
  const setCols = cols.filter((c) => !pk.includes(c));
  sql += setCols.length
    ? ` ON CONFLICT (${pk.join(", ")}) DO UPDATE SET ${setCols.map((c) => `${c} = excluded.${c}`).join(", ")}`
    : ` ON CONFLICT (${pk.join(", ")}) DO NOTHING`;
  const stmt = db.prepare(sql);
  const tx = db.transaction((rs: Record<string, unknown>[]) => {
    for (const r of rs) stmt.run(cols.map((c) => r[c] ?? null));
  });
  tx(rows);
}

const A = "acct1";
const now = 1_700_000_000_000;

console.log("Schema + worker upsert:");
check("hydrate account", () =>
  upsert("accounts", [{ id: A, email: "me@x.com", display_name: "Me", imap_host: "imap.x", imap_port: 993, app_password_enc: "enc", auth_type: "password", status: "active", created_at: now, last_sync_at: now, prefs_json: null }]),
);
check("upsert contact", () =>
  upsert("contacts", [{ id: "c1", account_id: A, email: "bob@x.com", name: "Bob", avatar_color: "#abc", last_message_at: now, last_snippet: "hi", message_count: 2, unread_count: 1, sender_type: "person" }]),
);
check("upsert thread", () =>
  upsert("threads", [{ id: "t1", account_id: A, contact_id: "c1", thread_key: "k1", subject: "Hello", snippet: "hi", last_message_at: now, message_count: 2, unread_count: 1, participants_json: '[{"address":"bob@x.com","name":"Bob"}]', is_group: 0, sender_type: "person" }]),
);
check("upsert messages", () =>
  upsert("messages", [
    { id: "m1", account_id: A, thread_id: "t1", contact_id: "c1", mailbox: "All", imap_uid: 10, message_id: "<m1@x>", from_email: "bob@x.com", from_name: "Bob", to_json: "[]", cc_json: "[]", subject: "Hello", date: now, direction: "in", snippet: "hi", body_text: "hi there", body_html: "<p>hi there</p>", has_body: 1, seen: 0, flagged: 0, has_attachments: 0, in_inbox: 1 },
    { id: "m2", account_id: A, thread_id: "t1", contact_id: "c1", mailbox: "All", imap_uid: 11, message_id: "<m2@x>", from_email: "me@x.com", from_name: "Me", to_json: "[]", cc_json: "[]", subject: "Re: Hello", date: now + 1, direction: "out", snippet: "reply", body_text: "reply", body_html: "<p>reply</p>", has_body: 1, seen: 1, flagged: 0, has_attachments: 0, in_inbox: 1 },
  ]),
);

console.log("Idempotency / in-place update (no cascade wipe):");
check("re-upsert thread keeps its messages (no cascade delete)", () => {
  upsert("threads", [{ id: "t1", account_id: A, contact_id: "c1", thread_key: "k1", subject: "Hello edited", snippet: "hi", last_message_at: now, message_count: 2, unread_count: 0, participants_json: "[]", is_group: 0, sender_type: "person" }]);
  const n = (db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE thread_id='t1'`).get() as { n: number }).n;
  if (n !== 2) throw new Error(`messages lost after thread re-upsert: ${n}`);
});
check("partial contact_state upsert (pin only)", () => {
  upsert("contact_state", [{ account_id: A, contact_id: "c1", pinned: 1 }]);
  upsert("contact_state", [{ account_id: A, contact_id: "c1", muted: 1 }]);
  const r = db.prepare(`SELECT pinned, muted FROM contact_state WHERE account_id=? AND contact_id=?`).get(A, "c1") as { pinned: number; muted: number };
  if (r.pinned !== 1 || r.muted !== 1) throw new Error(`state merge wrong: ${JSON.stringify(r)}`);
});

// Column-aware insert (relay insertRow) — a contact row from getContactLocal
// carries a joined `custom_name` that is NOT a contacts column; the relay must
// drop it instead of throwing (this was the relay-thread/send 502).
function insertRowColumnAware(table: string, row: Record<string, unknown>) {
  const valid = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
  const cols = Object.keys(row).filter((c) => c !== "account_id" && valid.has(c));
  if (valid.has("account_id")) cols.push("account_id");
  const placeholders = cols.map(() => "?").join(", ");
  db.prepare(`INSERT OR IGNORE INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`).run(
    cols.map((c) => (c === "account_id" ? A : (row[c] ?? null))),
  );
}
console.log("Column-aware relay insert (the 502 fix):");
check("insert contact row that includes joined custom_name (must not throw)", () => {
  // shape of getContactLocal: contacts.* + contact_state.custom_name
  insertRowColumnAware("contacts", { id: "c2", account_id: A, email: "joined@x.com", name: "Joined", message_count: 0, unread_count: 0, custom_name: "My Alias" });
  const r = db.prepare(`SELECT id FROM contacts WHERE id='c2'`).get();
  if (!r) throw new Error("contact c2 not inserted");
  db.prepare(`DELETE FROM contacts WHERE id='c2'`).run(); // cleanup so later counts hold
});

console.log("reads.ts queries (exact SQL):");
const CONTACTS = `
  SELECT c.*, cs.pinned, cs.muted, cs.archived, cs.snoozed_until, cs.custom_name,
         EXISTS(SELECT 1 FROM messages m WHERE m.account_id = c.account_id AND m.contact_id = c.id AND m.list_unsubscribe IS NOT NULL) AS has_unsubscribe,
         EXISTS(SELECT 1 FROM threads t WHERE t.account_id = c.account_id AND t.contact_id = c.id AND t.is_group = 0) AS has_direct,
         EXISTS(SELECT 1 FROM messages m JOIN threads t ON t.id = m.thread_id WHERE m.account_id = c.account_id AND m.contact_id = c.id AND t.is_group = 0 AND m.in_inbox = 1) AS in_inbox,
         (SELECT COUNT(*) FROM threads t WHERE t.account_id = c.account_id AND t.contact_id = c.id AND t.is_group = 0 AND t.message_count > 0) AS thread_count
    FROM contacts c LEFT JOIN contact_state cs ON cs.account_id = c.account_id AND cs.contact_id = c.id
   WHERE c.account_id = ? ORDER BY (c.last_message_at IS NULL), c.last_message_at DESC`;
check("getContactsLocal", () => {
  const rows = db.prepare(CONTACTS).all(A) as Record<string, unknown>[];
  if (rows.length !== 1) throw new Error(`expected 1 contact, got ${rows.length}`);
  if (Number(rows[0].thread_count) !== 1) throw new Error(`thread_count wrong: ${rows[0].thread_count}`);
});
check("getGroupsLocal", () => {
  db.prepare(`SELECT t.id, t.contact_id, t.subject, t.snippet, t.last_message_at, t.unread_count, t.participants_json, ts.custom_name, ts.muted, ts.archived, EXISTS(SELECT 1 FROM messages m WHERE m.thread_id = t.id AND m.in_inbox = 1) AS in_inbox FROM threads t LEFT JOIN thread_state ts ON ts.account_id = t.account_id AND ts.thread_id = t.id WHERE t.account_id = ? AND t.is_group = 1 AND t.message_count > 0 ORDER BY (t.last_message_at IS NULL), t.last_message_at DESC`).all(A);
});
check("getThreadsForContactLocal", () => {
  const rows = db.prepare(`SELECT * FROM threads WHERE account_id = ? AND contact_id = ? AND is_group = 0 AND message_count > 0 ORDER BY (last_message_at IS NULL), last_message_at DESC`).all(A, "c1");
  if (rows.length !== 1) throw new Error(`expected 1 thread, got ${rows.length}`);
});
check("getMessagesForThreadLocal", () => {
  const rows = db.prepare(`SELECT * FROM messages WHERE account_id = ? AND thread_id = ? ORDER BY COALESCE(internal_date, date) ASC`).all(A, "t1");
  if (rows.length !== 2) throw new Error(`expected 2 messages, got ${rows.length}`);
});
check("getContactLocal", () => {
  const r = db.prepare(`SELECT c.*, cs.custom_name FROM contacts c LEFT JOIN contact_state cs ON cs.account_id = c.account_id AND cs.contact_id = c.id WHERE c.account_id = ? AND c.id = ?`).get(A, "c1");
  if (!r) throw new Error("contact not found");
});
check("getThreadRowLocal", () => {
  if (!db.prepare(`SELECT * FROM threads WHERE account_id = ? AND id = ?`).get(A, "t1")) throw new Error("thread not found");
});
check("sync_state cursor query", () => {
  upsert("sync_state", [{ account_id: A, mailbox: "All", uid_validity: 1, highest_uid: 11, oldest_uid: 1, fully_backfilled: 0, last_sync_at: now }]);
  db.prepare(`SELECT * FROM sync_state`).all();
});
check("stubs query (sync upload)", () => {
  db.prepare(`SELECT id, account_id, thread_id, contact_id, mailbox, imap_uid, message_id, date, direction, seen, flagged, in_inbox, gm_thrid FROM messages ORDER BY COALESCE(internal_date, date) DESC LIMIT 400`).all();
});
check("threadStubs query (sync upload)", () => {
  db.prepare(`SELECT id, account_id, contact_id, thread_key, subject, gm_thrid FROM threads WHERE account_id = ? ORDER BY (last_message_at IS NULL), last_message_at DESC LIMIT 600`).all(A);
});

// ── Reply re-filing via hydrated stubs (the "Re: …" thread-split fix) ───────────
// Zero-state: the relay's :memory: starts with no thread rows, so a reply whose key
// drifted (Gmail rewrites the SENDER's Message-ID) used to forge a new "Re: …"
// thread. The client now ships thread identity stubs + gm_thrid on message stubs;
// the relay hydrates them so getThreadByGmThrid finds the home thread and upsertThread
// re-files the reply into it. Replicate that exact SQL here.
console.log("Reply re-filing via hydrated stubs (thread-split fix):");
// ROBUST path: gm_thrid is denormalized onto the thread row, so a drifted reply
// resolves the home thread by a SINGLE-TABLE lookup — with NO dependency on the
// establishing message's stub being in the hydrated window (the fragility that split
// same-THRID mail into two topics). Mirrors hydrateThreadStubs (6-col insert) +
// getThreadByGmThrid (direct lookup) + upsertThread (COALESCE on subject + gm_thrid).
check("thread-column gm_thrid → getThreadByGmThrid resolves home thread (no message stub)", () => {
  db.prepare(`INSERT OR IGNORE INTO threads (id, account_id, contact_id, thread_key, subject, gm_thrid) VALUES (?, ?, ?, ?, ?, ?)`)
    .run("tG", A, "c1", "mid:<root@gmail.com>", "ראשי", "THRID-123");
  // Direct thread lookup — note: NO message row exists for this thread.
  const home = db.prepare(`SELECT * FROM threads WHERE account_id = ? AND gm_thrid = ? LIMIT 1`).get(A, "THRID-123") as { id: string; thread_key: string } | undefined;
  if (!home || home.id !== "tG") throw new Error(`thread-column gm_thrid did not resolve home thread: ${JSON.stringify(home)}`);
  // upsertThread on the home key re-files into the SAME thread id (no new "Re:" row);
  // COALESCE keeps the existing subject + gm_thrid.
  const refiled = db.prepare(`INSERT INTO threads (id, account_id, contact_id, thread_key, subject, gm_thrid) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(account_id, thread_key) DO UPDATE SET subject = COALESCE(threads.subject, excluded.subject), gm_thrid = COALESCE(threads.gm_thrid, excluded.gm_thrid) RETURNING id`).get("new-uuid", A, "c1", home.thread_key, "Re: ראשי", "THRID-123") as { id: string };
  if (refiled.id !== "tG") throw new Error(`reply forged a new thread instead of re-filing: ${refiled.id}`);
  const row = db.prepare(`SELECT subject, gm_thrid FROM threads WHERE id='tG'`).get() as { subject: string; gm_thrid: string };
  if (row.subject !== "ראשי") throw new Error(`re-file clobbered the subject: ${row.subject}`);
  if (row.gm_thrid !== "THRID-123") throw new Error(`re-file clobbered gm_thrid: ${row.gm_thrid}`);
  db.prepare(`DELETE FROM threads WHERE id='tG'`).run();
});
// LEGACY fallback: a thread written before gm_thrid lived on the row (column NULL)
// still resolves via a message filed under the THRID (the message-join), so existing
// data keeps working until it self-heals through upsertThread's COALESCE.
check("legacy fallback: message-join gm_thrid → getThreadByGmThrid resolves home thread", () => {
  db.prepare(`INSERT OR IGNORE INTO threads (id, account_id, contact_id, thread_key, subject) VALUES (?, ?, ?, ?, ?)`)
    .run("tL", A, "c1", "mid:<legacy@gmail.com>", "ישן");
  db.prepare(`INSERT OR IGNORE INTO messages (id, account_id, thread_id, contact_id, mailbox, imap_uid, message_id, date, direction, seen, flagged, in_inbox, gm_thrid, has_body) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`)
    .run("mL1", A, "tL", "c1", "All", 21, "<legacy@gmail.com>", now, "out", 1, 0, 1, "THRID-legacy");
  // Direct lookup misses (thread column NULL); the fallback join resolves it.
  const direct = db.prepare(`SELECT * FROM threads WHERE account_id = ? AND gm_thrid = ? LIMIT 1`).get(A, "THRID-legacy");
  if (direct) throw new Error(`legacy thread unexpectedly had gm_thrid set`);
  const home = db.prepare(`SELECT t.* FROM threads t JOIN messages m ON m.thread_id = t.id WHERE m.account_id = ? AND m.gm_thrid = ? LIMIT 1`).get(A, "THRID-legacy") as { id: string } | undefined;
  if (!home || home.id !== "tL") throw new Error(`legacy fallback did not resolve home thread: ${JSON.stringify(home)}`);
  db.prepare(`DELETE FROM messages WHERE id='mL1'`).run();
  db.prepare(`DELETE FROM threads WHERE id='tL'`).run();
});

console.log("local-first mutations (exact SQL):");
check("mark seen UPDATE", () => {
  db.prepare(`UPDATE messages SET seen = ?, flagged = ?, in_inbox = ? WHERE id = ?`).run(1, 0, 1, "m1");
});
check("delete IN clause", () => {
  db.prepare(`DELETE FROM messages WHERE id IN (?)`).run("doesnotexist");
});
check("tombstone insert", () => {
  db.prepare(`INSERT OR IGNORE INTO deleted_messages (account_id, message_id, deleted_at) VALUES (?, ?, ?)`).run(A, "<gone@x>", now);
});
check("delete thread cascade-free (manual)", () => {
  db.prepare(`DELETE FROM messages WHERE account_id = ? AND thread_id = ?`).run(A, "t1");
  db.prepare(`DELETE FROM threads WHERE account_id = ? AND id = ?`).run(A, "t1");
  db.prepare(`DELETE FROM thread_state WHERE account_id = ? AND thread_id = ?`).run(A, "t1");
});

// ── Reader-mode projection must stay LINEAR ───────────────────────────────────
// toReaderHtml runs in the BROWSER, on the main thread, over a whole email body.
// Its tidy-up regexes repeat groups over runs of <br> and whitespace — and a
// group that can start with `\s*` lets consecutive iterations split the same
// whitespace run in exponentially many ways. That is not a slow path, it is a
// frozen phone: the real case (a Zoom newsletter, 29 KB of table layout) took 68
// SECONDS on a desktop and locked the chat solid on mobile. Feed the shape that
// triggers it and require it to finish in a blink.
console.log("reader-mode projection (no catastrophic backtracking):");
check("pathological <br>/whitespace body projects in well under a second", () => {
  // Long whitespace runs between many <br>s, ending on text so the {3,} repeat
  // has to keep re-trying alternative splits — the exact shape unwrapped table
  // layout produces.
  const body = `<div>${("<br>" + " ".repeat(40)).repeat(40)}tail</div>`;
  const t0 = Date.now();
  toReaderHtml(body);
  const ms = Date.now() - t0;
  if (ms > 1000) throw new Error(`took ${ms}ms — a repeat group is backtracking again`);
});

// ── Plain-text linkifier ──────────────────────────────────────────────────────
// A text/plain body carries no markup, so its URLs are only clickable because
// findLinks locates them. Two ways to get this wrong: miss a real link, or swallow
// text that isn't one (a filename, a version, the period ending the sentence).
console.log("plain-text linkify:");
const linksOf = (s: string) => findLinks(s).map((l) => `${l.text}|${l.href}`);
const linkCase = (name: string, text: string, expected: string[]) =>
  check(name, () => {
    const got = linksOf(text);
    if (got.join(" ") !== expected.join(" ")) {
      throw new Error(`got [${got.join(", ")}] want [${expected.join(", ")}]`);
    }
  });

linkCase("plain https URL", "see https://x.co/a now", ["https://x.co/a|https://x.co/a"]);
linkCase("bare www gets a scheme", "at www.x.co/a", ["www.x.co/a|https://www.x.co/a"]);
linkCase("sentence period is not part of the link", "go to https://x.co/a.", [
  "https://x.co/a|https://x.co/a",
]);
linkCase("a bracket the URL never opened is dropped", "(see https://x.co/a)", [
  "https://x.co/a|https://x.co/a",
]);
linkCase("a balanced pair inside the URL is kept", "https://x.co/a_(b)", [
  "https://x.co/a_(b)|https://x.co/a_(b)",
]);
linkCase("two links on one line", "https://a.co and https://b.co/x", [
  "https://a.co|https://a.co",
  "https://b.co/x|https://b.co/x",
]);
linkCase("filenames and versions are NOT links", "index.js broke in v1.2.3 (see notes.md)", []);
linkCase("an email address is not linkified", "write to bob@x.co", []);
check("offsets slice back to the link text", () => {
  const text = "קישור: https://x.co/a — תודה";
  const [l] = findLinks(text);
  if (!l) throw new Error("no link found in an RTL line");
  if (text.slice(l.start, l.end) !== l.text) throw new Error("start/end don't bound the URL");
});
check("firstUrl agrees with the bubble's link", () => {
  const got = firstUrl("hi www.x.co/a, then https://y.co");
  if (got !== "https://www.x.co/a") throw new Error(`firstUrl = ${got}`);
});
check("firstUrl on a link-free body is null", () => {
  if (firstUrl("no links here at all") !== null) throw new Error("matched something");
});

// ── Rich-text linkifier ───────────────────────────────────────────────────────
// A message typed in our composer is sent as HTML, so a URL in it is text inside
// markup — dead unless linkifyHtml wraps it. It must never touch markup, never
// nest an anchor inside an existing one, and stop a link at an escaped bracket.
console.log("rich-text linkify:");
const anchorOf = (u: string, text = u) =>
  `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>`;
const htmlCase = (name: string, html: string, expected: string) =>
  check(name, () => {
    const got = linkifyHtml(html);
    if (got !== expected) throw new Error(`got ${got}
      want ${expected}`);
  });
htmlCase(
  "a URL typed in the composer becomes a link",
  '<div dir="auto">ראה https://x.co/a.</div>',
  `<div dir="auto">ראה ${anchorOf("https://x.co/a")}.</div>`,
);
htmlCase("bare www gets a scheme", "<p>www.x.co</p>", `<p>${anchorOf("https://www.x.co", "www.x.co")}</p>`);
htmlCase(
  "an existing anchor is left alone (no nesting)",
  '<a href="https://x.co">https://x.co</a> and https://y.co',
  `<a href="https://x.co">https://x.co</a> and ${anchorOf("https://y.co")}`,
);
htmlCase(
  "attributes are never rewritten",
  '<img alt="https://x.co" src="data:,"><span style="color:red">hi</span>',
  '<img alt="https://x.co" src="data:,"><span style="color:red">hi</span>',
);
htmlCase(
  "an escaped closing bracket ends the link",
  "&lt;https://x.co/a&gt;",
  `&lt;${anchorOf("https://x.co/a")}&gt;`,
);
htmlCase(
  "an encoded ampersand stays encoded in href and text",
  "https://x.co/?a=1&amp;b=2",
  anchorOf("https://x.co/?a=1&amp;b=2"),
);
htmlCase("link-free html is returned untouched", "<b>no links</b>", "<b>no links</b>");

// ── Body self-heal: which rows openThread re-fetches ──────────────────────────
// getMessagesMissingBody decides when a STORED body is re-downloaded. Besides "no
// body yet" and "mojibake", it repairs a body that landed WITHOUT its html (a fetch
// that ended early parses a multipart/alternative down to its text part alone, and
// that used to persist as has_body=1 forever — leaving a designed mail readable only
// as raw text). Legacy rows predate has_html_part, so they're judged by shape, which
// makes this a heuristic worth pinning down: it must catch the broken ones, leave
// genuinely-plain mail alone, and CONVERGE — no row may re-download on every open.
console.log("body self-heal (getMessagesMissingBody):");
const heal = createMemoryDb();
try {
  heal.prepare(
    `INSERT INTO accounts (id,email,display_name,imap_host,imap_port,app_password_enc,auth_type,status,created_at)
     VALUES ('a','u@x','U','imap.gmail.com',993,'x','password','active',0)`,
  ).run();
  heal.prepare(`INSERT INTO contacts (id,account_id,email,name) VALUES ('c','a','z@zoom.us','Zoom')`).run();
  heal.prepare(`INSERT INTO threads (id,account_id,contact_id,thread_key,subject) VALUES ('t','a','c','k','s')`).run();
  const addMsg = (id: string, over: Record<string, unknown>) => {
    const row: Record<string, unknown> = {
      id, account_id: "a", thread_id: "t", contact_id: "c", mailbox: "All",
      imap_uid: 10 + Number(id.slice(1)), message_id: `<${id}>`, date: 0, direction: "in",
      has_body: 1, seen: 1, flagged: 0, has_attachments: 0, in_inbox: 1, ...over,
    };
    const cols = Object.keys(row);
    heal
      .prepare(`INSERT INTO messages (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      .run(...cols.map((c) => row[c]));
  };
  // m1 the real-world case: a legacy row (has_html_part unknown) holding only the
  // text part of a mail whose raw source is many times bigger → re-fetch.
  addMsg("m1", { body_text: "x".repeat(5385), rfc822_size: 61578 });
  addMsg("m2", { body_text: "x".repeat(1000), rfc822_size: 3500 }); // really plain text
  addMsg("m3", { body_text: "x".repeat(500), rfc822_size: 5_000_000, has_attachments: 1 }); // size explained
  addMsg("m4", { body_text: "hi", rfc822_size: 9000, has_html_part: 1 }); // known-rich, stored text-only
  addMsg("m5", { body_text: "hi", body_html: "<b>hi</b>", rfc822_size: 9000, has_html_part: 1 }); // fine
  addMsg("m6", { body_text: "hi", body_html: "   ", rfc822_size: 40000, has_html_part: 1 }); // blank html
  addMsg("m7", { rfc822_size: 9000, has_body: 0 }); // never fetched
  addMsg("m8", { body_text: "hi", rfc822_size: 61578, imap_uid: 0 }); // local mirror — unfetchable
  const missing = () =>
    runWithDb(heal, () => getMessagesMissingBody("a", "t").map((m) => m.id)).sort().join(",");
  check("re-fetches only the broken/never-fetched rows", () => {
    const got = missing();
    if (got !== "m1,m4,m6,m7") throw new Error(`got ${got}`);
  });
  check("converges — a repaired row is not re-fetched again", () => {
    // m1 turned out to really be plain text; m4 came back rich. Neither may recur.
    runWithDb(heal, () => {
      setMessageBody("m1", "x".repeat(5385), null, "s", null, false, null);
      setMessageBody("m4", "hi", "<b>rich</b>", "s", null, false, null);
    });
    const got = missing();
    if (got !== "m6,m7") throw new Error(`got ${got}`);
  });
} finally {
  heal.close();
}

// ── Stable-id: server (node:crypto) and client (Web Crypto) MUST agree ─────────
// The relay re-keys rows with src/lib/sync/stable-id.ts; the browser mints the same
// ids for locally-created rows via an async Web Crypto twin in local-first.ts. If
// the two ever diverge (different hash, different length), ON CONFLICT(id) merges
// silently stop matching. Replicate the client's exact algorithm here and assert it
// is byte-for-byte equal to the server's for a spread of natural keys.
async function clientStableId(
  ...parts: (string | number | null | undefined)[]
): Promise<string> {
  const data = new TextEncoder().encode(parts.map((p) => String(p ?? "")).join("\x00"));
  const buf = await crypto.subtle.digest("SHA-1", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, STABLE_ID_LEN);
}

// ── Hebrew dates in outgoing mail survive a small-icu runtime ─────────────────
// The attribution lines we put INTO outgoing mail are Hebrew, so their dates must
// look Hebrew too. `toLocaleString("he-IL")` needs Hebrew locale data and falls
// back to en-US *silently* without it — which is what nodejs-mobile's small-icu
// build (the on-device relay) would do, and no developer machine ever does. These
// guard both halves: the shape is right on ANY runtime, and it still agrees with
// real he-IL where real he-IL exists.
console.log("Hebrew mail dates (no Intl, small-icu safe):");
{
  const vectors: [Date, string][] = [
    [new Date(2025, 10, 24, 18, 0, 0), "24.11.2025, 18:00:00"],
    [new Date(2026, 0, 5, 4, 3, 2), "5.1.2026, 4:03:02"], // D/M/H unpadded, m/s padded
    [new Date(2026, 11, 31, 23, 59, 59), "31.12.2026, 23:59:59"],
    [new Date(2026, 6, 1, 0, 0, 0), "1.7.2026, 0:00:00"], // midnight is "0", not "00"
    [new Date(2024, 1, 29, 18, 45, 1), "29.2.2024, 18:45:01"], // leap day
  ];
  for (const [d, want] of vectors) {
    check(`${want} — locale-data-free`, () => {
      const got = formatHebrewDateTime(d);
      if (got !== want) throw new Error(`got ${got}, want ${want}`);
    });
  }
  // Only meaningful on a full-icu host; on small-icu he-IL IS en-US, so comparing
  // would "pass" against the very fallback we're defending against.
  const hasHebrew = Intl.DateTimeFormat.supportedLocalesOf(["he"]).length > 0;
  if (hasHebrew) {
    check("agrees with real he-IL toLocaleString (full-icu host)", () => {
      for (const [d] of vectors) {
        const native = d.toLocaleString("he-IL");
        const ours = formatHebrewDateTime(d);
        if (native !== ours) throw new Error(`he-IL says "${native}", we say "${ours}"`);
      }
    });
  } else {
    ok("skipped he-IL cross-check (host has no Hebrew locale data — small-icu)");
  }
}

// ── The local layer, projected onto what the screens read ──────────────
// These run the REAL statements against the REAL schema, because the failures
// here are ones reading cannot catch: a clause SQLite refuses to parse, a
// parameter in the wrong position, a sub-select that silently matches nothing.
function checkStateProjection() {
  console.log("");
  console.log("local-layer projection (real SQL, real schema):");

  // Its OWN rows, rather than the shared fixtures: this ran before those
  // existed and quietly tested nothing against an empty table. A check that
  // depends on another check having run first is a check that will lie later.
  // Explicit SQL rather than insertRowColumnAware, which pins every row to the
  // shared account `A` — so these would have landed in the wrong account and
  // INSERT OR IGNORE would have swallowed it, leaving the checks below passing
  // against nothing.
  const ACC = "state-acct";
  const now = Date.now();
  db.prepare(
    `INSERT INTO accounts (id, email, app_password_enc, imap_host, imap_port, created_at, status, auth_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(ACC, "state@x.com", "enc", "imap.x", 993, now, "active", "password");
  db.prepare(`INSERT INTO contacts (id, account_id, email, name) VALUES (?, ?, ?, ?)`).run(
    "sc1",
    ACC,
    // Deliberately mixed case: addresses are matched case-insensitively.
    "Bob@X.com",
    "Bob",
  );
  db.prepare(
    `INSERT INTO threads (id, account_id, contact_id, thread_key, subject) VALUES (?, ?, ?, ?, ?)`,
  ).run("st1", ACC, "sc1", "mid:<AbC@x>", "hi");

  const contactStep = `INSERT INTO contact_state (account_id, contact_id, pinned, custom_name)
    SELECT ?, id, ?, ? FROM (SELECT id FROM contacts WHERE account_id = ? AND LOWER(email) = ?) WHERE true
    ON CONFLICT(account_id, contact_id) DO UPDATE SET pinned = excluded.pinned, custom_name = excluded.custom_name`;
  const threadStep = `INSERT INTO thread_state (account_id, thread_id, pinned)
    SELECT ?, id, ? FROM (SELECT id FROM threads WHERE account_id = ? AND thread_key = ?) WHERE true
    ON CONFLICT(account_id, thread_id) DO UPDATE SET pinned = excluded.pinned`;

  check("the projection statement is one SQLite will accept", () => {
    // `INSERT ... SELECT ... ON CONFLICT` does not parse without a WHERE to end
    // the select on — SQLite cannot otherwise tell which clause the ON CONFLICT
    // belongs to. Dropping that `WHERE true` as noise breaks every write here.
    db.prepare(contactStep);
    db.prepare(threadStep);
  });

  check("a decision reaches the row the screens read", () => {
    db.prepare(contactStep).run(ACC, 1, "בוב מהעבודה", ACC, "bob@x.com");
    const row = db
      .prepare(`SELECT pinned, custom_name FROM contact_state WHERE contact_id = 'sc1'`)
      .get() as { pinned: number; custom_name: string };
    if (row?.pinned !== 1 || !row.custom_name) throw new Error(JSON.stringify(row));
  });

  check("a decision about an UNSYNCED conversation waits instead of vanishing", () => {
    // The reason local_state and thread_state are separate tables. On a new
    // device every decision arrives before the mail it refers to.
    const before = (db.prepare(`SELECT COUNT(*) n FROM thread_state`).get() as { n: number }).n;
    db.prepare(threadStep).run(ACC, 1, ACC, "mid:<not-synced-here@x>");
    const after = (db.prepare(`SELECT COUNT(*) n FROM thread_state`).get() as { n: number }).n;
    if (after !== before) throw new Error("it invented a row for a thread that is not here");
  });

  check("a thread key is matched case-sensitively", () => {
    // It is "mid:<Message-ID>", and a Message-ID is case-sensitive. Folding it
    // like an address would match nothing, so every pin and rename on a
    // conversation would quietly disappear.
    db.prepare(threadStep).run(ACC, 1, ACC, "mid:<AbC@x>");
    db.prepare(threadStep).run(ACC, 0, ACC, "mid:<abc@x>");
    const row = db.prepare(`SELECT pinned FROM thread_state WHERE thread_id = 'st1'`).get() as {
      pinned: number;
    };
    if (row?.pinned !== 1) {
      throw new Error(`a differently-cased key matched the same thread: ${JSON.stringify(row)}`);
    }
  });

  check("an older record cannot overwrite a newer local decision", () => {
    // A reply from the mailbox can arrive after the user has changed the same
    // field again on this device.
    const w = `INSERT INTO local_state (account_id, key, field, value, ts, device)
      VALUES (?,?,?,?,?,?) ON CONFLICT(account_id, key, field) DO UPDATE SET
        value = excluded.value, ts = excluded.ts, device = excluded.device
      WHERE excluded.ts > local_state.ts
         OR (excluded.ts = local_state.ts AND excluded.device > local_state.device)`;
    db.prepare(w).run(ACC, "contact:bob@x.com", "pinned", "true", 200, "phone");
    db.prepare(w).run(ACC, "contact:bob@x.com", "pinned", "false", 100, "laptop");
    const row = db
      .prepare(`SELECT value, ts FROM local_state WHERE key = 'contact:bob@x.com'`)
      .get() as { value: string; ts: number };
    if (row?.ts !== 200 || row.value !== "true") throw new Error(JSON.stringify(row));
  });
}

// ── The local layer, merged across devices ───────────────────────────────────
// This travels in the user's own mailbox, so every device folds the same log and
// they must all reach the same answer. A merge that is order-dependent, or that
// re-stamps during compaction, loses a decision the user already made — quietly,
// and on one device only, which is the hardest kind to believe a report of.
function checkStateMerge() {
  console.log("");
  console.log("local-layer merge:");

  const op = (k: string, f: string, v: unknown, t: number, d: string): StateOp =>
    ({ k, f, v, t, d }) as StateOp;
  const KEY = contactKey("Bob@Example.com");

  check("a natural key is normalised, so two devices agree on it", () => {
    if (contactKey("BOB@example.com ") !== contactKey("bob@example.com")) {
      throw new Error("the same correspondent must produce the same key");
    }
  });

  check("later wins, per field", () => {
    const view = mergeOps([
      op(KEY, "pinned", true, 100, "a"),
      op(KEY, "pinned", false, 200, "b"),
      op(KEY, "custom_name", "Bob", 50, "a"),
    ]);
    if (view.get(KEY)?.get("pinned") !== false) throw new Error("the later pin must win");
    if (view.get(KEY)?.get("custom_name") !== "Bob") {
      throw new Error("an untouched field must survive another field's change");
    }
  });

  check("two devices changing DIFFERENT fields both win", () => {
    // The whole reason this is a log of operations rather than a document.
    const view = mergeOps([
      op(KEY, "pinned", true, 100, "phone"),
      op(KEY, "muted", true, 101, "laptop"),
    ]);
    if (view.get(KEY)?.get("pinned") !== true || view.get(KEY)?.get("muted") !== true) {
      throw new Error("one device's change erased the other's");
    }
  });

  check("merging is order-independent", () => {
    const ops = [
      op(KEY, "pinned", true, 100, "a"),
      op(KEY, "pinned", false, 300, "b"),
      op(KEY, "pinned", true, 200, "c"),
    ];
    const forward = mergeOps(ops).get(KEY)?.get("pinned");
    const backward = mergeOps([...ops].reverse()).get(KEY)?.get("pinned");
    if (forward !== false || backward !== false) {
      throw new Error(`order changed the answer: ${forward} vs ${backward}`);
    }
  });

  check("an exact tie is broken the same way on every device", () => {
    const a = mergeOps([op(KEY, "pinned", true, 100, "aaa"), op(KEY, "pinned", false, 100, "bbb")]);
    const b = mergeOps([op(KEY, "pinned", false, 100, "bbb"), op(KEY, "pinned", true, 100, "aaa")]);
    if (a.get(KEY)?.get("pinned") !== b.get(KEY)?.get("pinned")) {
      throw new Error("two devices would disagree for ever");
    }
  });

  check("clearing a field travels (null is not 'unset')", () => {
    const view = mergeOps([
      op(KEY, "custom_name", "Bob", 100, "a"),
      op(KEY, "custom_name", null, 200, "b"),
    ]);
    if (view.get(KEY)?.get("custom_name") !== null) {
      throw new Error("un-naming someone must reach the other device");
    }
  });

  check("compaction keeps the ORIGINAL timestamps", () => {
    // Re-stamping at compaction time is the one way this design can lose a
    // decision it had already resolved: a compacted stale value would beat a
    // newer change still in flight from another device.
    const packed = compact([
      op(KEY, "pinned", true, 100, "a"),
      op(KEY, "pinned", false, 200, "b"),
    ]);
    if (packed.length !== 1 || packed[0].t !== 200) {
      throw new Error(`compaction re-stamped: ${JSON.stringify(packed)}`);
    }
    const later = mergeOps([...packed, op(KEY, "pinned", true, 300, "c")]);
    if (later.get(KEY)?.get("pinned") !== true) {
      throw new Error("a compacted value beat a newer change");
    }
  });

  check("compaction produces the same bytes on every device", () => {
    const ops = [
      op(contactKey("z@x.com"), "muted", true, 10, "a"),
      op(KEY, "pinned", true, 20, "b"),
      op(KEY, "custom_name", "Bob", 30, "c"),
    ];
    const one = encodeDoc(compact(ops));
    const two = encodeDoc(compact([...ops].reverse()));
    if (one !== two) throw new Error("two devices would write different snapshots");
  });

  check("a document that is not ours is skipped, not fatal", () => {
    // The folder is in a real mailbox: anything can turn up in it.
    for (const junk of ["", "not json", "{}", '{"v":99,"ops":[]}', '{"v":1,"ops":"no"}']) {
      if (decodeDoc(junk).length !== 0) throw new Error(`accepted junk: ${junk}`);
    }
    const mixed = JSON.stringify({ v: 1, ops: [op(KEY, "pinned", true, 1, "a"), { k: 5 }] });
    if (decodeDoc(mixed).length !== 1) throw new Error("one bad op discarded the good ones");
  });

  check("the record WARNS the reader before it carries any data", () => {
    // This is the only warning that reaches the moment the decision is made:
    // the user meets this folder in Gmail, not in the app. Losing the text to a
    // refactor would leave an opaque blob, and an opaque message is one you
    // delete — taking every name they ever gave anyone with it.
    const body = encodeDoc([op(KEY, "pinned", true, 1, "a")]);
    const explanation = body.slice(0, body.indexOf(DATA_MARKER));
    if (!explanation.includes("מחיקת")) throw new Error("the Hebrew warning is gone");
    if (!/Deleting this folder/i.test(explanation)) {
      throw new Error("the English warning is gone");
    }
    if (body.indexOf(DATA_MARKER) <= 0) {
      throw new Error("the data must come AFTER the explanation, not before it");
    }
  });

  check("an older record with no explanation still reads", () => {
    // Records written before the explanation existed are pure JSON. Refusing
    // them would strand settings the user already has.
    const legacy = JSON.stringify({ v: 1, ops: [op(KEY, "pinned", true, 1, "a")] });
    if (decodeDoc(legacy).length !== 1) throw new Error("a legacy record was stranded");
  });

  check("a marker inside the DATA does not confuse the reader", () => {
    const tricky = op(KEY, "custom_name", `a name containing ${DATA_MARKER}`, 1, "a");
    const back = decodeDoc(encodeDoc([tricky]));
    if (back.length !== 1 || back[0].v !== tricky.v) {
      throw new Error(`lost to its own marker: ${JSON.stringify(back)}`);
    }
  });

  check("a document round-trips", () => {
    const ops = [op(KEY, "pinned", true, 1, "a"), op(KEY, "custom_name", null, 2, "b")];
    const back = decodeDoc(encodeDoc(ops));
    if (JSON.stringify(back) !== JSON.stringify(ops)) {
      throw new Error(`round trip changed it: ${JSON.stringify(back)}`);
    }
  });
}

// ── The notification watermark may never claim more than was looked at ───────
// The cursor only ever moves FORWARDS, so anything it passes is never notified
// by any path again. That makes "how far may we advance it" the one piece of
// arithmetic here whose mistakes are both invisible and permanent.
function checkMuting() {
  console.log("");
  console.log("muting, in the background watcher:");

  const mail = {
    uid: 1,
    from: "noisy@list.example",
    fromName: "A List",
    subject: "Re: the thread",
    messageId: "<new@x>",
    inReplyTo: "<root@x>",
    reference: "<root@x>",
  };

  check("a muted CORRESPONDENT is not announced", () => {
    if (!isMutedMail(new Set(["contact:noisy@list.example"]), mail)) {
      throw new Error("the sender was muted and it still notified");
    }
  });

  check("a muted CONVERSATION is not announced", () => {
    // Matched on the thread's root, which is what every message in the
    // conversation agrees on — not on the new message's own id.
    if (!isMutedMail(new Set(["thread:mid:<root@x>"]), mail)) {
      throw new Error("the conversation was muted and it still notified");
    }
  });

  check("muting something else does not silence this", () => {
    if (isMutedMail(new Set(["contact:someone@else.example", "thread:mid:<other@x>"]), mail)) {
      throw new Error("it silenced mail the user never muted");
    }
  });

  check("an empty muted set silences nothing", () => {
    // The failure direction that matters: an unreadable folder returns an empty
    // set, and that must mean "tell the user", never "tell them nothing".
    if (dropMuted(new Set(), [mail]).length !== 1) {
      throw new Error("an empty set suppressed mail");
    }
  });

  check("archiving is not muting", () => {
    // Archive hides a conversation from the list. Treating it as silence would
    // quietly make it mean something the user never asked it to mean.
    if (isMutedMail(new Set(["thread:mid:<root@x>:archived"]), mail)) {
      throw new Error("an archive key was read as a mute");
    }
  });
}

function checkWatermark() {
  console.log("");
  console.log("new-mail watermark:");

  check("a clean run advances to the mailbox ceiling", () => {
    const got = safeWatermark([101, 102, 103], [101, 102, 103], 150);
    if (got !== 150) throw new Error(`got ${got}, expected the ceiling 150`);
  });

  check("a dropped fetch stops BELOW the first message it failed to describe", () => {
    // summarizeMail swallows a mid-fetch disconnect by contract, so a short
    // answer is normal. Advancing to the ceiling here would silence 102 and 103
    // for ever, in both the long poll and the periodic check.
    const got = safeWatermark([101, 102, 103], [101], 150);
    if (got !== 101) throw new Error(`got ${got}, expected 101`);
  });

  check("a fetch that returned nothing at all advances nothing", () => {
    const got = safeWatermark([101, 102], [], 150);
    if (got !== 100) throw new Error(`got ${got}, expected 100`);
  });

  check("out-of-order replies are judged by identity, not by position", () => {
    const got = safeWatermark([101, 102, 103], [103, 101, 102], 150);
    if (got !== 150) throw new Error(`got ${got}, expected the ceiling 150`);
  });
}

// ── The native runtime must be 16 KB-page aligned ──────────────────────
// Android 15+ runs some devices on 16 KB memory pages. A .so whose LOAD segments
// are aligned to 4 KB will not load there AT ALL — which in this app means no
// server, so nothing works — and Play requires 16 KB support for targetSdk 35+.
//
// It is invisible on a 4 KB device, which is every phone this was ever tested
// on: libnode.so shipped at 0x1000 for months and the only warning was a system
// dialog on a fresh install, which named the wrong two libraries.
//
// libnode.so is gitignored (84MB), so a clean clone has nothing to check and the
// guard skips. It is here for the machine that builds the APK.
// pdf.js refuses to run when the worker it spawns is a different version from
// the library that spawned it ("API version does not match Worker version"),
// and the worker is a COPY in public/ rather than something the bundler
// resolves. A dependency bump would therefore break every file preview, at
// runtime, on the phone — with nothing in the build to say so.
// The text part of a mail is a real reader's view, not a leftover.
//
// A notification preview, a watch, a screen reader and a plain-text client all
// read it. A list that lost its bullets and a link that lost its address are
// worse than no formatting at all, so the conversion keeps both.
function checkPlainTextPart() {
  console.log("");
  console.log("the plain-text part of a composed mail:");

  check("lines and bullets survive", () => {
    const out = htmlToText("<div>\u05e9\u05dc\u05d5\u05dd<br>\u05e8\u05d1</div><ul><li>\u05d0\u05d7\u05ea</li><li>\u05e9\u05ea\u05d9\u05d9\u05dd</li></ul>");
    if (!out.includes("\u2022 \u05d0\u05d7\u05ea")) throw new Error(JSON.stringify(out));
    if (!out.includes("\u05e9\u05dc\u05d5\u05dd\n\u05e8\u05d1")) throw new Error(JSON.stringify(out));
  });
  check("a link keeps its address", () => {
    const out = htmlToText('<a href="https://example.com/x">the page</a>');
    if (out !== "the page (https://example.com/x)") throw new Error(JSON.stringify(out));
  });
  check("a link that IS its address is not doubled", () => {
    const out = htmlToText('<a href="https://example.com">https://example.com</a>');
    if (out !== "https://example.com") throw new Error(JSON.stringify(out));
  });
  check("entities come back as characters", () => {
    const out = htmlToText("a &amp; b &nbsp;&lt;c&gt;");
    if (out !== "a & b  <c>") throw new Error(JSON.stringify(out));
  });
  check("formatting leaves no residue", () => {
    const out = htmlToText('<b style="color:red">x</b><span>y</span>');
    if (out !== "xy") throw new Error(JSON.stringify(out));
  });
}

// A theme colour is not a design decision, and must not reach a mailbox.
//
// The canvas rule reads `color:` in a body as "the writer chose a design". The
// editor inserts one by itself — `color: var(--fg)`, copied out of the cascade
// — the moment a list or an alignment moves text into a new block. Left in, an
// ordinary chat message arrives on the white paper canvas because somebody
// made a list.
function checkOutgoingThemeColors() {
  console.log("");
  console.log("outgoing HTML keeps real colours only:");

  check("a theme variable is dropped", () => {
    const out = stripThemeColors('<span style="color: var(--fg);">x</span>');
    if (out.includes("color")) throw new Error(out);
    if (!out.includes(">x<")) throw new Error(out);
  });
  check("a real colour travels", () => {
    const out = stripThemeColors('<b style="color: rgb(220, 38, 38)">x</b>');
    if (!out.includes("color: rgb(220, 38, 38)")) throw new Error(out);
  });
  check("the rest of a mixed style survives", () => {
    const out = stripThemeColors('<span style="color:var(--fg);font-size:24px">x</span>');
    if (!out.includes("font-size:24px")) throw new Error(out);
    if (out.includes("var(")) throw new Error(out);
  });
  check("a body with no variable is returned untouched", () => {
    const src = '<div style="text-align:center"><b>x</b></div>';
    if (stripThemeColors(src) !== src) throw new Error(stripThemeColors(src));
  });
}

// A sender who writes <font size="1"> means a footnote. The tag survives the
// sanitizer, so losing only its SIZE is the worst of both worlds: the text is
// still there, shouting, in a place the sender meant to whisper.
function checkLegacyFontTag() {
  console.log("");
  console.log("legacy <font> presentation:");

  const run = (html: string, fidelity: boolean) =>
    sanitizeEmailHtml(html, fidelity ? { fidelity: true } : {});

  for (const fidelity of [false, true]) {
    const where = fidelity ? "fidelity" : "bubble";
    check(`${where}: font size/face/color survive`, () => {
      const out = run('<font size="1" color="#666666" face="Arial">x</font>', fidelity);
      for (const want of ["font-size:10px", "color:#666666", "font-family:Arial"]) {
        if (!out.includes(want)) throw new Error(`${want} missing from ${out}`);
      }
    });
    check(`${where}: a relative size counts from 3`, () => {
      const out = run('<font size="+2">x</font>', fidelity);
      if (!out.includes("font-size:24px")) throw new Error(out);
    });
    check(`${where}: the author's alignment survives`, () => {
      // Our own letters are sent as text-align; incoming mail often says
      // align="". Both have to come back, or a centred line is read as a
      // plain one — and the sent copy of our own letter would not match what
      // the recipient was shown.
      const styled = run('<div style="text-align:center">x</div>', fidelity);
      if (!styled.includes("text-align:center")) throw new Error(styled);
      const legacyAttr = run('<div align="right">x</div>', fidelity);
      if (!legacyAttr.includes("text-align:right")) throw new Error(legacyAttr);
      // And nothing but a keyword gets through.
      const junk = run('<div style="text-align:url(x)">x</div>', fidelity);
      if (junk.includes("text-align")) throw new Error(junk);
    });
    check(`${where}: <hr size> is a thickness, not a font size`, () => {
      // Reading it as one would be nonsense; `size` is only a font attribute.
      const out = run('<hr size="2">', fidelity);
      if (out.includes("font-size")) throw new Error(out);
    });
  }
}

// A calendar part is only sometimes the invitation itself.
//
// Every text/calendar part used to be swallowed — treated as the mechanism
// behind an RSVP card — so a calendar FILE someone sent arrived as nothing at
// all: the bubble showed a lone paperclip and the file could not be opened,
// saved, or even named. The card stands in for the file only for a real iMIP
// invitation; anything else is an attachment like any other.
function checkCalendarAttachment() {
  console.log("");
  console.log("a calendar file is a file:");

  const row = (calendarJson: string | null): MessageRow =>
    ({
      id: "m1",
      thread_id: "t1",
      account_id: "a1",
      direction: "out",
      from_email: "me@x.com",
      from_name: null,
      to_json: "[]",
      cc_json: null,
      subject: "s",
      date: 1,
      internal_date: 1,
      snippet: "",
      body_text: "",
      body_html: null,
      has_attachments: 1,
      attachments_json: JSON.stringify([
        { index: 0, filename: "shared.ics", contentType: "text/calendar", size: 752, inline: false, contentId: null },
      ]),
      calendar_json: calendarJson,
    }) as unknown as MessageRow;

  const event = { summary: "Lunch", start: 1, end: 2, allDay: false, location: null, organizer: "boss@x.com" };

  check("a shared .ics with no card keeps its chip", () => {
    const dto = messageDTO(row(null));
    if (dto.attachments.length !== 1) throw new Error("the file vanished from the bubble");
    if (dto.attachments[0].filename !== "shared.ics") throw new Error(JSON.stringify(dto.attachments));
  });

  check("a PUBLISH calendar file keeps its chip", () => {
    const dto = messageDTO(row(JSON.stringify({ method: "PUBLISH", event })));
    if (dto.attachments.length !== 1) throw new Error("a published calendar is still a file");
  });

  check("a REQUEST invitation shows the card instead", () => {
    const dto = messageDTO(row(JSON.stringify({ method: "REQUEST", event })));
    if (dto.attachments.length !== 0) throw new Error("an invite should not also show a raw .ics");
    if (!dto.calendar) throw new Error("the card is missing");
  });

  check("a CANCEL is an invitation too", () => {
    const dto = messageDTO(row(JSON.stringify({ method: "CANCEL", event })));
    if (dto.attachments.length !== 0) throw new Error(JSON.stringify(dto.attachments));
  });
}

// A size written into a Hebrew line must not come out backwards.
//
// "752 B" rendered as "B 752" on the attachment chip: bidi reorders an LTR run
// that sits in an RTL paragraph. The isolates travel inside the string, so this
// holds wherever the size is dropped — a chip, a list row, a sentence.
function checkByteDirection() {
  console.log("");
  console.log("a file size keeps its direction:");

  check("the run is isolated", () => {
    const out = formatBytes(752);
    if (!out.startsWith("⁦") || !out.endsWith("⁩")) {
      throw new Error(`not isolated: ${JSON.stringify(out)}`);
    }
    if (out.slice(1, -1) !== "752 B") throw new Error(JSON.stringify(out));
  });

  check("an empty size stays empty", () => {
    // An invisible isolate pair would make `size > 0 ? … : null` checks on the
    // STRING truthy, drawing an empty line under every attachment without one.
    if (formatBytes(0) !== "") throw new Error(JSON.stringify(formatBytes(0)));
  });

  check("nothing renders a raw size any more", () => {
    // Three copies of the same formatter drifted apart; the bug lived in all of
    // them. One definition, so the next fix reaches every screen.
    const hits = execSync('git grep -ln "function formatSize" -- src || true')
      .toString()
      .trim();
    if (hits) throw new Error(`a private size formatter is back in: ${hits}`);
  });
}

function checkFilesAreAMessage() {
  console.log("");
  console.log("files alone are a message:");

  check("a file with no caption previews as its name", () => {
    const out = makeSnippetFor("", [{ filename: "voice.m4a" }]);
    if (out !== "\u{1F4CE} voice.m4a") throw new Error(JSON.stringify(out));
  });

  check("more files than one are counted, inside an isolate", () => {
    // A Hebrew filename followed by a bare "+1" is reordered into nonsense (law 5).
    const out = makeSnippetFor(null, [{ filename: "a.m4a" }, { filename: "b.m4a" }]);
    if (out !== "\u{1F4CE} a.m4a \u2066+1\u2069") throw new Error(JSON.stringify(out));
  });

  check("the body's own images are not files", () => {
    const out = makeSnippetFor("", [{ filename: "logo.png", inline: true }]);
    if (out !== "") throw new Error(JSON.stringify(out));
  });

  check("text still wins", () => {
    const out = makeSnippetFor("hello", [{ filename: "a.m4a" }]);
    if (out !== "hello") throw new Error(JSON.stringify(out));
  });

  check("nothing invents a body out of the filenames", () => {
    // The relay used to demand a non-empty body, so the client joined the filenames
    // with commas to get past it — and that invention went out inside the real mail,
    // as if the person had typed it.
    const hits = execSync('git grep -ln "f.name).join" -- src || true').toString().trim();
    if (hits) throw new Error(`a filename body is back in: ${hits}`);
  });

  check("both send routes accept a files-only message", () => {
    for (const route of ["relay-compose", "relay-send"]) {
      const src = readFileSync(`src/app/api/sync/${route}/route.ts`, "utf8");
      if (!src.includes("hasFiles")) throw new Error(`${route} lost its files-only path`);
    }
  });
}

function checkPdfWorker() {
  const copy = "public/pdf.worker.min.mjs";
  const source = "node_modules/pdfjs-dist/build/pdf.worker.min.mjs";
  if (!existsSync(source)) return; // no install here; nothing to compare against

  console.log("");
  console.log("pdf.js worker:");
  check("public/ copy matches the installed pdfjs-dist", () => {
    if (!existsSync(copy)) {
      throw new Error(`${copy} is missing — copy it from ${source}`);
    }
    const a = readFileSync(copy);
    const b = readFileSync(source);
    if (!a.equals(b)) {
      throw new Error(`${copy} is stale — copy it again from ${source}`);
    }
  });
  // The fonts and cmaps are fetched by URL at render time, so a missing
  // directory is not a build error — it is a Hebrew invoice with letters
  // quietly missing from it.
  for (const dir of ["standard_fonts", "cmaps"]) {
    check(`public/pdfjs/${dir} is present`, () => {
      if (!existsSync(`public/pdfjs/${dir}`)) {
        throw new Error(`copy node_modules/pdfjs-dist/${dir} to public/pdfjs/${dir}`);
      }
    });
  }
}

function checkNativeAlignment() {
  const libs = [
    "mobile/android/app/src/main/jniLibs/arm64-v8a/libnode.so",
    "mobile/android/app/src/main/jniLibs/x86_64/libnode.so",
    // The emulator's runtime. It ships in no release, but it IS what the
    // Android-8-to-14 paths get verified on, so a 4 KB-aligned copy of it would
    // quietly stop the API 37 emulator (which runs 16 KB pages for real) from
    // starting the app at all — and that failure would look like our bug.
    "mobile/android/app/src/debug/jniLibs/x86_64/libnode.so",
  ].filter((f) => existsSync(f));

  if (libs.length === 0) return; // nothing built here; nothing to say

  console.log("");
  console.log("native runtime (16 KB pages):");
  for (const lib of libs) {
    check(`${lib.split("/").pop()} in ${lib.split("/").slice(-2, -1)[0]} is 16 KB aligned`, () => {
      const buf = readFileSync(lib);
      if (buf.readUInt32BE(0) !== 0x7f454c46) throw new Error("not an ELF file");
      if (buf[4] !== 2) throw new Error("not ELF64");
      const phoff = Number(buf.readBigUInt64LE(0x20));
      const phentsize = buf.readUInt16LE(0x36);
      const phnum = buf.readUInt16LE(0x38);
      const bad: string[] = [];
      let loads = 0;
      for (let i = 0; i < phnum; i++) {
        const off = phoff + i * phentsize;
        if (buf.readUInt32LE(off) !== 1 /* PT_LOAD */) continue;
        loads++;
        const align = Number(buf.readBigUInt64LE(off + 0x30));
        if (align < 16384) bad.push(`0x${align.toString(16)}`);
      }
      if (loads === 0) throw new Error("no PT_LOAD segments — unreadable ELF");
      if (bad.length) {
        throw new Error(
          `${bad.length}/${loads} LOAD segments under 16 KB (${bad.join(", ")}). ` +
            "Rebuild with -Wl,-z,max-page-size=16384 -Wl,-z,common-page-size=16384.",
        );
      }
    });
  }
}

// The app is its own server, over plain HTTP on loopback — and Android 16 no
// longer exempts loopback from the "no cleartext" default.
//
// Without the network security config below, the WebView refuses the page with
// net::ERR_CLEARTEXT_NOT_PERMITTED and the app sits for ever on "the local
// server did not come up". It happened for real, the morning after the test
// phone took the OS update, with nothing in the app having changed — so the
// file is load-bearing in a way nothing else points at.
function checkCleartextLoopback() {
  console.log("");
  console.log("the APK may talk to its own server:");

  const manifest = "mobile/android/app/src/main/AndroidManifest.xml";
  const config = "mobile/android/app/src/main/res/xml/network_security_config.xml";

  check("the manifest points at a network security config", () => {
    const xml = readFileSync(manifest, "utf8");
    if (!/android:networkSecurityConfig="@xml\/network_security_config"/.test(xml)) {
      throw new Error(
        "AndroidManifest has no networkSecurityConfig: on Android 16 the WebView " +
          "then refuses http://127.0.0.1 and the app never leaves its boot screen",
      );
    }
  });

  check("it permits cleartext to loopback, and only loopback", () => {
    const xml = readFileSync(config, "utf8");
    if (!/cleartextTrafficPermitted="true"/.test(xml)) {
      throw new Error("the config no longer permits cleartext at all");
    }
    if (!/<domain[^>]*>127\.0\.0\.1<\/domain>/.test(xml)) {
      throw new Error("127.0.0.1 is not in the config; that is the address the server listens on");
    }
    // A base-config (or a wildcard domain) would open cleartext to the whole
    // internet, which is a different thing entirely from talking to yourself.
    if (/<base-config[^>]*cleartextTrafficPermitted="true"/.test(xml)) {
      throw new Error("base-config permits cleartext globally — narrow it to loopback");
    }
  });
}

// ── Hebrew notifications: the folder MUST be values-iw ──────────────────
// Android packs a Hebrew locale as the LEGACY code "iw" when it matches
// resources, so a `values-he` folder is never consulted — the strings sit in the
// APK, `aapt2 dump resources` shows them, and not one of them ever reaches the
// screen. That is not a hypothetical: it is how this app shipped until
// 2026-11-26, and the only reason it was caught is that someone compared a
// notification against AppCompat's own Hebrew, which is stored under `iw`.
//
// It fails silently in BOTH directions (rename the folder back and nothing
// errors, it just quietly speaks English), which is exactly what a guard is for.
function checkHebrewResources() {
  console.log("");
  console.log("Android Hebrew resources:");

  const res = "mobile/android/app/src/main/res";
  check("Hebrew lives in values-iw, not values-he", () => {
    if (existsSync(`${res}/values-he`)) {
      throw new Error(
        "values-he exists: Android matches Hebrew as the legacy code 'iw', " +
          "so nothing in values-he is ever used. Rename it to values-iw.",
      );
    }
    if (!existsSync(`${res}/values-iw`)) throw new Error("values-iw is missing entirely");
  });

  // Both dictionaries stay in sync is a project rule for he/en in the page; the
  // same rule applies here, where a missing key is an English word in an
  // otherwise Hebrew notification.
  const names = (file: string): string[] =>
    [...readFileSync(file, "utf8").matchAll(/<(?:string|plurals) name="([^"]+)"/g)].map(
      (m) => m[1],
    );
  for (const file of ["strings.xml", "plurals.xml"]) {
    check(`${file}: every default key has a Hebrew one`, () => {
      const missing = names(`${res}/values/${file}`).filter(
        (n) => !names(`${res}/values-iw/${file}`).includes(n),
      );
      // app_name and the Capacitor-managed identifiers are deliberately untranslated.
      const real = missing.filter(
        (n) => !["app_name", "title_activity_main", "package_name", "custom_url_scheme"].includes(n),
      );
      if (real.length) throw new Error(`no Hebrew for: ${real.join(", ")}`);
    });
  }
}

// ── Notification locators: the Java shell and the page must agree ─────────────
// A notification carries the mail's identity as a query string, built in
// MailNotifier.java and read by mail-locator.ts. Java cannot import the TypeScript
// names, so this is the thing that keeps them in step: drift here would not crash,
// it would quietly land every tapped notification on the chat list.
function checkLocators() {
  console.log("");
  console.log("notification locator (page ↔ Android shell):");

  const java = readFileSync(
    "mobile/android/app/src/main/java/com/dumbemail/app/MailNotifier.java",
    "utf8",
  );
  for (const [field, param] of Object.entries(LOCATOR_PARAMS)) {
    check(`${field} -> "${param}" is the name MailNotifier.java writes`, () => {
      if (!new RegExp(`"${param}"`).test(java)) {
        throw new Error(`MailNotifier.java has no "${param}" — one side was renamed`);
      }
    });
  }

  check("a locator round-trips out of the query string", () => {
    const loc = parseLocator(
      `?${LOCATOR_PARAMS.from}=bob%40x.com&${LOCATOR_PARAMS.reference}=%3Croot%40x%3E` +
        `&${LOCATOR_PARAMS.subject}=Re%3A+hello`,
    );
    if (loc?.from !== "bob@x.com") throw new Error(`from=${loc?.from}`);
    if (loc?.reference !== "<root@x>") throw new Error(`reference=${loc?.reference}`);
    if (loc?.subject !== "Re: hello") throw new Error(`subject=${loc?.subject}`);
  });

  check("the locator names the mailbox the mail arrived in", () => {
    // Without this the page resolves a notification against whichever mailbox it
    // happens to be showing, which in a multi-account install is a coin flip.
    const loc = parseLocator(`?${LOCATOR_PARAMS.mailbox}=me%40x.com&${LOCATOR_PARAMS.from}=b%40x.com`);
    if (loc?.mailbox !== "me@x.com") throw new Error(`mailbox=${loc?.mailbox}`);
  });

  check("a locator with no identity reads as absent", () => {
    if (parseLocator(`?${LOCATOR_PARAMS.nonce}=123`) !== null) {
      throw new Error("an empty locator must not produce a lookup that always misses");
    }
  });

  // The candidates exist to find a thread that threadKeyFor already stored, so
  // whatever IT would key this mail as has to be one of them. Checked over the
  // header shapes real mail actually arrives with, including the no-message-id
  // fallback.
  const envelopes = [
    { messageId: "<a@x>", inReplyTo: null, references: [], subject: "hello" },
    { messageId: "<b@x>", inReplyTo: "<a@x>", references: [], subject: "Re: hello" },
    { messageId: "<c@x>", inReplyTo: "<b@x>", references: ["<a@x>", "<b@x>"], subject: "Re: hello" },
    { messageId: null, inReplyTo: null, references: [], subject: "no ids at all" },
  ];
  for (const e of envelopes) {
    check(`threadKeyFor's key is offered for ${JSON.stringify(e.subject)}`, () => {
      const counterpartyEmail = "bob@x.com";
      const want = threadKeyFor({ ...e, counterpartyEmail });
      const got = threadKeyCandidates({
        messageId: e.messageId ?? undefined,
        inReplyTo: e.inReplyTo ?? undefined,
        reference: e.references[0],
        from: counterpartyEmail,
        subject: e.subject,
      });
      if (!got.includes(want)) throw new Error(`want ${want}, candidates ${got.join(" | ")}`);
    });
  }
}

// ── Preferences: device half vs account half ─────────────────────────────────
// The theme used to be a property of the MAILBOX, so signing into a second
// account on the same phone changed the colours underneath you. The fix was to
// split the preferences by where they belong; these guards are what keep the
// split from rotting, because the failure is silent — a key that drifts to the
// wrong side just quietly starts syncing, or quietly stops.
function checkPrefScopes() {
  console.log("");
  console.log("preferences (device half vs account half):");

  check("every preference is classified, exactly once", () => {
    const all = Object.keys(DEFAULT_PREFS);
    const device = Object.keys(deviceScoped(DEFAULT_PREFS));
    const account = Object.keys(accountScoped(DEFAULT_PREFS));
    const union = [...device, ...account].sort();
    if (union.length !== all.length || union.some((k, i) => k !== all.sort()[i])) {
      const missing = all.filter((k) => !union.includes(k));
      const twice = device.filter((k) => account.includes(k));
      throw new Error(
        `unclassified: [${missing}] / in both: [${twice}] — a new pref must land on one side`,
      );
    }
  });

  check("the account half carries no device preference", () => {
    // This is the regression that would bring the original bug back: a theme
    // reaching the database again, and a second mailbox overwriting it.
    const leaked = Object.keys(accountScoped(DEFAULT_PREFS)).filter((k) =>
      (DEVICE_PREF_KEYS as readonly string[]).includes(k),
    );
    if (leaked.length) throw new Error(`would be stored on the account: ${leaked.join(", ")}`);
  });

  check("the device half is exactly DEVICE_PREF_KEYS", () => {
    const got = Object.keys(deviceScoped(DEFAULT_PREFS)).sort();
    const want = [...DEVICE_PREF_KEYS].sort();
    if (got.join(",") !== want.join(","))
      throw new Error(`got [${got}], expected [${want}]`);
  });

  check("the cookie survives a round trip the way the BROWSER reads it", () => {
    // The device half has no other home, so the cookie round trip IS the
    // feature. This caught nothing in review and everything on the phone: the
    // pruning step read document.cookie with the server's parser, which does
    // not decode, got "no preferences" back, and erased the cookie — so the
    // theme reset to the default on the first account switch.
    const wire = serializePrefsCookie(DEFAULT_PREFS);
    const back = parseRawPrefsCookie(wire);
    if (back.theme !== DEFAULT_PREFS.theme || back.lang !== DEFAULT_PREFS.lang) {
      throw new Error(`lost on the way back: ${JSON.stringify(back)}`);
    }
    if (Object.keys(deviceScoped(back)).length !== DEVICE_PREF_KEYS.length) {
      throw new Error("the device half did not survive the round trip");
    }
  });

  check("the server's parser is NOT the browser's parser", () => {
    // Stated as a test so nobody "simplifies" the two into one: the server is
    // handed a decoded value, the browser reads a percent-encoded one.
    const wire = serializePrefsCookie(DEFAULT_PREFS);
    if (Object.keys(parsePrefsCookie(wire)).length !== 0) {
      throw new Error("parsePrefsCookie should NOT understand the raw wire form");
    }
    if (parsePrefsCookie(decodeURIComponent(wire)).theme !== DEFAULT_PREFS.theme) {
      throw new Error("parsePrefsCookie should understand the decoded form");
    }
  });

  check("switching accounts keeps the device's look, takes the mailbox's settings", () => {
    // The real bug lived HERE, server-side: /api/auth/switch rewrote the whole
    // cookie from the target account's row, so the second mailbox repainted the
    // app in its own colours. Splitting the prefs on the client fixed nothing
    // by itself — the response's Set-Cookie landed afterwards and won.
    const thisDevice = { theme: "dracula", lang: "en", chatWallpaper: "glow" } as const;
    const otherMailbox = { theme: "light", lang: "he", signature: "from the other inbox" };
    const next = prefsForAccountSwitch(thisDevice, otherMailbox);
    if (next.theme !== "dracula") throw new Error(`theme became ${next.theme}`);
    if (next.lang !== "en") throw new Error(`lang became ${next.lang}`);
    if (next.signature !== "from the other inbox")
      throw new Error("the mailbox's own settings must still follow it");
  });

  check("the settings route accepts every ACCOUNT preference", () => {
    // readReceipts was account-scoped, was sent by the client, and was missing
    // from the route's Zod schema — which strips unknown keys SILENTLY. So the
    // toggle moved, the UI showed it on, and nothing ever reached the database:
    // no outgoing message asked for a receipt and no incoming request was
    // honoured, for everyone, since the feature shipped. Nothing failed; it just
    // quietly did not exist.
    const route = readFileSync("src/app/api/settings/route.ts", "utf8");
    const schema = route.slice(route.indexOf("const schema"), route.indexOf("export async function GET"));
    const missing = Object.keys(accountScoped(DEFAULT_PREFS)).filter(
      (k) => !new RegExp(`(^|[^\w])${k}\s*:`).test(schema),
    );
    if (missing.length) {
      throw new Error(`silently dropped by the PUT schema: ${missing.join(", ")}`);
    }
  });

  check("the theme list is derived, not hand-copied", () => {
    // It was a hand-written list of four while the app had eight, so a user on
    // one of the other four had their whole settings PUT rejected with a 400.
    const route = readFileSync("src/app/api/settings/route.ts", "utf8");
    if (/theme: z\.enum\(\s*\[/.test(route)) {
      throw new Error("theme must come from THEMES, not from a literal list");
    }
  });

  check("the theme is on the device side", () => {
    // Named on its own because it is the one the user asked for: one person with
    // five mailboxes is still one person who prefers dark.
    if (!("theme" in deviceScoped(DEFAULT_PREFS)))
      throw new Error("theme must belong to the device, not the mailbox");
  });
}

async function checkAsync(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    ok(name);
  } catch (e) {
    fail(name, e);
  }
}

// ── A dead in-app server must NOT be reported as "no connection" ──────────────
// The app is its own server, so a fetch that cannot CONNECT means our own node
// process stopped answering — not that the phone is offline. Saying "no stable
// connection" there sent people to fight their Wi-Fi while the one thing that
// helps (reopen the app) went unsaid. The split rests on one signal, so it is
// worth a guard: could-not-connect → stalled, timed-out → offline, and in a
// BROWSER never "stalled" at all, because "reopen the app" is nonsense advice
// there. The log line is asserted too — it is the only place the real reason
// is allowed to appear.
async function checkConnectionClassifier() {
  console.log("");
  console.log("a dead in-app server is not an offline phone:");

  // isNativeShell() reads <html data-shell>; stub just enough of the DOM, and
  // leave `window` undefined so the module installs no listeners.
  const dataset: { shell?: string } = {};
  (globalThis as unknown as { document: unknown }).document = {
    documentElement: { dataset },
  };

  const conn = await import("../src/lib/client/connection");

  const refused = new TypeError("Failed to fetch");
  const timeout = new DOMException("The operation timed out.", "TimeoutError");

  function run(shell: "native" | "web", err: unknown): { state: string; log: string } {
    dataset.shell = shell === "native" ? "native" : "web";
    conn.reportOnline(); // start from a clean slate every time
    const lines: string[] = [];
    const real = console.error;
    console.error = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      conn.reportRequestFailure(err, "/api/sync/relay-spike");
    } finally {
      console.error = real;
    }
    return { state: conn.getConnState(), log: lines.join("\n") };
  }

  check("in the app, a refused connection is 'stalled'", () => {
    const { state } = run("native", refused);
    if (state !== "stalled") throw new Error(`got ${state}`);
  });

  check("in the app, a TIMEOUT is still 'offline' (slow IMAP, not a dead server)", () => {
    const { state } = run("native", timeout);
    if (state !== "offline") throw new Error(`got ${state}`);
  });

  check("a DOMException keeps its name (not read through instanceof Error)", () => {
    if (!(timeout instanceof Error)) {
      // Exactly the runtime this guard exists for: if the name were read via
      // `instanceof Error`, this case would misclassify as stalled.
      const { state } = run("native", timeout);
      if (state !== "offline") throw new Error(`name lost → ${state}`);
    }
    const { log } = run("native", timeout);
    if (!log.includes("TimeoutError")) throw new Error("log lost the error name");
  });

  check("in a browser, a refused connection is NEVER 'stalled'", () => {
    const { state } = run("web", refused);
    if (state !== "offline") throw new Error(`got ${state}`);
  });

  check("reportStalled() in a browser degrades to offline", () => {
    dataset.shell = "web";
    conn.reportOnline();
    conn.reportStalled();
    if (conn.getConnState() !== "offline") throw new Error(`got ${conn.getConnState()}`);
  });

  check("a response clears the banner", () => {
    run("native", refused);
    conn.reportOnline();
    if (conn.getConnState() !== "online") throw new Error(`got ${conn.getConnState()}`);
  });

  // The reason is for the log, never the screen.
  check("the log names the conclusion, the url and the cause", () => {
    const { log } = run("native", refused);
    for (const must of ["[conn]", "STALLED", "/api/sync/relay-spike", "shell=native", "could not connect"]) {
      if (!log.includes(must)) throw new Error(`log is missing ${must}: ${log}`);
    }
  });

  check("the offline log says network, not a dead server", () => {
    const { log } = run("web", refused);
    if (!log.includes("OFFLINE (network)")) throw new Error(log);
    if (log.includes("STALLED")) throw new Error("web failure claimed STALLED");
  });

  // Both shells need their own words, in both languages.
  check("conn.stalled exists in both dictionaries and mentions no server", () => {
    for (const [lang, dict] of [["he", he], ["en", en]] as const) {
      const v = (dict as Record<string, string>)["conn.stalled"];
      if (!v) throw new Error(`${lang} is missing conn.stalled`);
      if (/שרת|server/i.test(v)) throw new Error(`${lang} conn.stalled leaks the server: ${v}`);
    }
  });

  delete (globalThis as unknown as { document?: unknown }).document;
}

// ── Re-auth releases the request that raised it (no page reload) ──────────────
// The sheet used to finish with window.location.reload(), which was the only way
// it had to re-fire the call that failed — taking the whole screen down to
// recover one request. Now the request awaits the prompt and retries itself. The
// store is the contract, so it gets a guard: one shared prompt per burst, one
// answer releasing every waiter, and a "false" answer that does NOT retry.
async function checkReauthStore() {
  console.log("");
  console.log("re-auth is awaited, not reloaded:");

  const ra = await import("../src/lib/client/reauth");

  await checkAsync("a burst of failures shares ONE prompt", async () => {
    const a = ra.requestReauth("bob@x.com");
    const b = ra.requestReauth("bob@x.com");
    const c = ra.requestReauth("OTHER@x.com"); // a second mailbox must not queue
    ra.resolveReauth(true);
    const got = await Promise.all([a, b, c]);
    if (got.join(",") !== "true,true,true") throw new Error(got.join(","));
  });

  await checkAsync("closing the sheet answers false (so nothing retries)", async () => {
    const p = ra.requestReauth("bob@x.com");
    ra.clearReauth();
    if ((await p) !== false) throw new Error("clearReauth did not answer false");
  });

  await checkAsync("an empty email never strands a caller", async () => {
    if ((await ra.requestReauth("  ")) !== false) throw new Error("expected false");
  });

  await checkAsync("resolving twice does not re-release stale waiters", async () => {
    const p = ra.requestReauth("bob@x.com");
    ra.resolveReauth(true);
    if ((await p) !== true) throw new Error("first answer lost");
    // A second answer (e.g. the sheet unmounting after success) must be inert:
    // a waiter that joined AFTER it would otherwise be freed by the wrong event.
    ra.resolveReauth(false);
    const later = ra.requestReauth("bob@x.com");
    let settled = false;
    void later.then(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    if (settled) throw new Error("a fresh waiter was released by a stale answer");
    ra.resolveReauth(true);
    if ((await later) !== true) throw new Error("fresh waiter never released");
  });

  // The one thing that must never happen: a retry loop. withReauthRetry is not
  // exported, so assert the SHAPE that prevents it — exactly one nested send().
  check("withReauthRetry retries exactly once, and never recurses", () => {
    const src = readFileSync("src/lib/client/relay.ts", "utf8");
    const from = src.indexOf("async function withReauthRetry");
    if (from < 0) throw new Error("withReauthRetry is gone");
    const body = src.slice(from, src.indexOf("\n}", from));
    const sends = (body.match(/await send\(\)/g) ?? []).length;
    if (sends !== 2) throw new Error(`expected 2 send() calls (try + one retry), found ${sends}`);
    if (/withReauthRetry\s*\(/.test(body)) throw new Error("withReauthRetry calls itself");
    // relayFailure skips the toast for AUTH_REQUIRED, so the retry path MUST
    // toast it or the failure is silent.
    if (!/toastError\(again\)/.test(body)) {
      throw new Error("a second AUTH_REQUIRED would fail silently");
    }
  });

  check("the re-auth sheet no longer reloads the page", () => {
    const src = readFileSync("src/components/ReAuthSheet.tsx", "utf8");
    // Comments stripped first: the file EXPLAINS the reload it replaced, and a
    // guard that reads prose fails on its own documentation (it did).
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    if (/location\.reload\(/.test(code)) throw new Error("window.location.reload() is back");
    if (!/resolveReauth\(true\)/.test(code)) throw new Error("success never releases the waiters");
  });
}

// ── The link sheet's address normalizer ───────────────────────────────────────
// Replacing window.prompt moved one real decision into our code: what to do
// with what the person typed. Two of these cases are not cosmetic.
//
// A bare `example.com` in an href is a RELATIVE path, so the link would point
// inside the message instead of at the web — the likeliest way to produce a dead
// link here, and the old prompt's "https://" prefill was its only defence.
//
// And `javascript:`/`data:` must NEVER be built on someone's behalf: this href
// ends up in outgoing mail, so creating one would be authoring an XSS payload
// for the recipient. normalizeLinkUrl returns null and the sheet refuses.
function checkLinkNormalizer() {
  console.log("");
  console.log("a typed address becomes a followable link:");

  const cases: [string, string | null][] = [
    // Left exactly as typed.
    ["https://example.com/a?b=1#c", "https://example.com/a?b=1#c"],
    ["http://example.com", "http://example.com"],
    ["HTTPS://Example.COM", "HTTPS://Example.COM"],
    ["mailto:bob@x.com", "mailto:bob@x.com"],
    ["tel:+972500000000", "tel:+972500000000"],
    // The whole point: a bare host is not a relative path.
    ["example.com", "https://example.com"],
    ["example.com/path", "https://example.com/path"],
    ["  example.com  ", "https://example.com"],
    // A bare address is obviously an email, not a host.
    ["bob@x.com", "mailto:bob@x.com"],
    // Refused.
    ["", null],
    ["   ", null],
    ["javascript:alert(1)", null],
    ["JavaScript:alert(1)", null],
    ["data:text/html,<script>alert(1)</script>", null],
    ["vbscript:msgbox(1)", null],
    ["file:///etc/passwd", null],
  ];

  for (const [input, want] of cases) {
    check(`${JSON.stringify(input)} → ${want === null ? "refused" : want}`, () => {
      const got = normalizeLinkUrl(input);
      if (got !== want) throw new Error(`got ${JSON.stringify(got)}`);
    });
  }

  // The sheet must actually honour the refusal rather than insert a broken
  // anchor, and it must not be the one deciding what a scheme means.
  check("the sheet refuses what the normalizer refuses", () => {
    const src = readFileSync("src/components/ui/LinkSheet.tsx", "utf8");
    if (!/normalizeLinkUrl\(value\)/.test(src)) throw new Error("the sheet does not normalize");
    if (!/if \(!url\)/.test(src)) throw new Error("the sheet does not refuse a null");
  });

  // One implementation of the save/restore, used by both entry points.
  check("both link entry points share one range helper", () => {
    for (const f of ["src/components/ui/SelectionFormatBar.tsx", "src/components/ui/ComposerTools.tsx"]) {
      const src = readFileSync(f, "utf8");
      if (/^function rangeInside/m.test(src)) throw new Error(`${f} has its own rangeInside again`);
    }
  });

  // And the dialog it replaced is gone for good.
  check("no window.prompt survives in the composer", () => {
    for (const f of ["src/components/ui/SelectionFormatBar.tsx", "src/components/ui/ComposerTools.tsx"]) {
      const code = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      if (/window\.prompt\(/.test(code)) throw new Error(`${f} still raises a system prompt`);
    }
  });
}

// ── No hardcoded Hebrew outside the dictionaries ──────────────────────────────
// A Hebrew string written inline is invisible as a bug: the app is Hebrew-first,
// so it looks right to everyone who develops it — and is simply WRONG for
// anyone running the app in English. The stores are where it kept happening,
// because they have no component to hang useT() on (toast.ts pushed "אירעה
// שגיאה", relay.ts pushed "מתעדכן לאט"). lib/client/t.ts is the answer; this
// guard is what stops the next one.
function checkNoInlineHebrew() {
  console.log("");
  console.log("user-visible text comes from the dictionaries:");

  const HEBREW = /[֐-׿]/;
  // Where a Hebrew literal would reach a user. Comments are stripped first —
  // this project comments in Hebrew on purpose, and a guard that reads prose
  // fails on documentation (it already did once, in the re-auth guard).
  const files = [
    "src/lib/client/toast.ts",
    "src/lib/client/relay.ts",
    "src/lib/client/api.ts",
    "src/lib/client/connection.ts",
    "src/lib/client/in-app-links.ts",
    "src/lib/client/t.ts",
    "src/components/Toaster.tsx",
    "src/components/ConnectionBanner.tsx",
    "src/components/ui/LinkSheet.tsx",
    "src/components/util/editor-range.ts",
  ];

  for (const f of files) {
    check(f.replace("src/", ""), () => {
      const code = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "");
      // Any quoted literal containing Hebrew letters.
      const hits = (code.match(/(["'`])(?:(?!\1)[^\\]|\\.)*\1/g) ?? []).filter((s) =>
        HEBREW.test(s),
      );
      if (hits.length) throw new Error(`inline Hebrew: ${hits.join(" · ")}`);
    });
  }
}

// ── The Play data-safety declaration must name buttons that exist ─────────────
// That file is what Google is told, in Google's own form, about how a person
// deletes their data. It pointed at Settings → "Clear data", a button that does
// not exist (it is "Wipe all my data", under "Data & storage") — so the one
// answer a reviewer might actually try to follow led nowhere. Nothing else in
// the repo connects a doc to a label, so renaming the button would break the
// declaration silently. This is that connection.
function checkPlayDocLabels() {
  console.log("");
  console.log("the Play declaration points at real buttons:");

  const doc = readFileSync("docs/PUBLISHING-DATASAFETY.md", "utf8");
  const dict = en as Record<string, string>;

  // Each label the declaration names, and the key it must match. English,
  // because the declaration is written in English.
  const named: [string, string][] = [
    ["wipe.buttonLabel", "the data-deletion button"],
    ["settings.section.data", "the section it lives in"],
  ];

  for (const [key, what] of named) {
    check(`${what} (${key}) is quoted verbatim`, () => {
      const label = dict[key];
      if (!label) throw new Error(`${key} is missing from en.ts`);
      if (!doc.includes(label)) {
        throw new Error(`the doc never says "${label}" — rename it there too`);
      }
    });
  }

  check("the old wording is gone", () => {
    if (/"Clear data"/.test(doc)) throw new Error('the doc still names "Clear data"');
  });
}

// ── Nothing may suggest the person's data is held anywhere but their device ───
// Law 2: the server stores none of anyone's mail, and the app must not imply
// otherwise. The "my data" screen is where that promise is most likely to leak,
// and it did: `app_password_enc` holds a PLACEHOLDER, never the password, but
// the screen printed that placeholder's ciphertext under "Password (encrypted)"
// — telling the person we keep their password. The route had always computed
// the truth (`passwordStored`); the UI simply never read it.
function checkNothingHeldByUs() {
  console.log("");
  console.log("the data screen claims nothing we do not hold:");

  const view = readFileSync("src/components/AccountDataView.tsx", "utf8");

  check("the screen reads the route's passwordStored flag", () => {
    if (!/data\.passwordStored/.test(view)) {
      throw new Error("the honest flag is computed server-side and ignored again");
    }
  });

  check("the ciphertext is not the default rendering", () => {
    // passwordEnc may still appear, but only on the "a real secret IS stored"
    // branch — never as the unconditional row.
    const idx = view.indexOf("data.passwordEnc");
    if (idx < 0) return; // removed entirely is fine too
    const guarded = view.lastIndexOf("!data.passwordStored", idx);
    if (guarded < 0) throw new Error("passwordEnc renders without checking passwordStored");
  });

  // The strings themselves must not put the person's data with us. These are the
  // variants the APK actually shows (the hosted originals stay for the web).
  const nativeFacing: string[] = [
    "mydata.subtitleNative",
    "mydata.introNative",
    "mydata.openHintNative",
    "mydata.passwordHashHintNative",
    "mydata.passwordNoneHintNative",
    "mydata.passwordNoneValue",
    "start.weight.linkNative",
    "login.gmailHelpNative",
    "logout.mailboxSafeNative",
    "logout.forgetDescNative",
    "logout.confirmBodyNative",
    "logout.workingNative",
    "logout.doneBodyOutNative",
    "logout.doneBodyKeptNative",
  ];
  // "with us" / "we keep" / "we hold" / "our server(s)" / "on the server".
  const OURS_HE = /אצלנו|אנחנו שומרים|אנחנו מחזיקים|שאנחנו מחזיקים|השרתים שלנו|בשרת שלנו/;
  const OURS_EN = /\b(with us|we keep|we hold|our servers?|on the server)\b/i;

  for (const key of nativeFacing) {
    check(`${key} puts nothing with us`, () => {
      const h = (he as Record<string, string>)[key];
      const e = (en as Record<string, string>)[key];
      if (!h || !e) throw new Error(`missing from a dictionary (he=${!!h} en=${!!e})`);
      if (OURS_HE.test(h)) throw new Error(`he: ${h}`);
      if (OURS_EN.test(e)) throw new Error(`en: ${e}`);
    });
  }
}

async function main() {
  checkMuting();
  checkStateMerge();
  checkStateProjection();
  checkWatermark();
  checkPrefScopes();
  checkLocators();
  checkHebrewResources();
  checkCleartextLoopback();
  checkNativeAlignment();
  checkPdfWorker();
  checkLegacyFontTag();
  checkOutgoingThemeColors();
  checkPlainTextPart();
  checkCalendarAttachment();
  checkByteDirection();
  checkFilesAreAMessage();

  await checkConnectionClassifier();
  await checkReauthStore();
  checkLinkNormalizer();
  checkNoInlineHebrew();
  checkPlayDocLabels();
  checkNothingHeldByUs();

  console.log("");
  console.log("stable-id server↔client agreement:");
  const vectors: (string | number | null | undefined)[][] = [
    [A, "contact", "bob@x.com"],
    [A, "thread", "k1"],
    [A, "message", "<m1@x>"],
    [A, "message", "All:10"], // mailbox:UID fallback (no Message-ID)
    ["acct2", "contact", "BOB@X.COM"], // case-sensitivity is intentional
    [A, "message", null], // null part coerces to ""
  ];
  for (const v of vectors) {
    await checkAsync(`agree on [${v.map(String).join(", ")}]`, async () => {
      const s = serverStableId(...v);
      const c = await clientStableId(...v);
      if (s !== c) throw new Error(`server=${s} client=${c}`);
      if (s.length !== STABLE_ID_LEN) throw new Error(`length ${s.length} != ${STABLE_ID_LEN}`);
    });
  }

  console.log("");
  console.log(failures === 0 ? "ALL PASSED ✅" : `${failures} FAILURE(S) ❌`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
