/**
 * Single source of truth for the thread / contact aggregate recompute SQL.
 *
 * These SET-clause fragments are shared by BOTH the server (better-sqlite3, in
 * queries.ts) and the client (the OPFS worker, in client/sync.ts &
 * client/local-first.ts). They were previously copy-pasted across all three,
 * which is dangerous: the contact rule below ("1:1 aggregates exclude group
 * threads") is a HARD invariant — if the copies drift, freshly-synced messages
 * silently vanish from the lists (which filter message_count > 0) while still
 * being found by search. Keep the rule in ONE place.
 *
 * The module has NO runtime imports on purpose, so the client bundle can import
 * these strings without pulling in better-sqlite3.
 *
 * Each call site wraps a fragment with its own `UPDATE <table> SET … WHERE …`
 * (the WHERE differs per site: `id = ?`, `id IN (…)`, `account_id = ? AND id = ?`).
 */

/** Thread aggregates: counts + last-message time + snippet, off the thread's messages. */
export const THREAD_AGGREGATE_SET = `
  message_count   = (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id),
  unread_count    = (SELECT COUNT(*) FROM messages WHERE thread_id = threads.id AND seen = 0),
  last_message_at = (SELECT MAX(COALESCE(internal_date, date)) FROM messages WHERE thread_id = threads.id),
  snippet         = (SELECT COALESCE(NULLIF(snippet, ''), subject) FROM messages WHERE thread_id = threads.id ORDER BY COALESCE(internal_date, date) DESC LIMIT 1)`;

/**
 * Contact 1:1 aggregates, scoped to NON-group threads only (t.is_group = 0).
 *
 * Why the scope: a thread keeps its original owner-contact even after reply-all
 * turns it into a group (is_group=1), but the UI shows that contact only their
 * direct threads (listThreadsByContact filters is_group=0). Counting group
 * traffic here would leave the 1:1 chat row with an inflated, unclearable unread
 * badge and a snippet/last-time bled through from a group conversation.
 */
export const CONTACT_AGGREGATE_SET = `
  message_count   = (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id
                       WHERE m.contact_id = contacts.id AND t.is_group = 0),
  unread_count    = (SELECT COUNT(*) FROM messages m JOIN threads t ON t.id = m.thread_id
                       WHERE m.contact_id = contacts.id AND t.is_group = 0 AND m.seen = 0),
  last_message_at = (SELECT MAX(COALESCE(m.internal_date, m.date)) FROM messages m JOIN threads t ON t.id = m.thread_id
                       WHERE m.contact_id = contacts.id AND t.is_group = 0),
  last_snippet    = (SELECT COALESCE(NULLIF(m.snippet, ''), m.subject) FROM messages m
                       JOIN threads t ON t.id = m.thread_id
                       WHERE m.contact_id = contacts.id AND t.is_group = 0
                       ORDER BY COALESCE(m.internal_date, m.date) DESC LIMIT 1)`;
