# Zero-state architecture

Goal: the server persists **nothing sensitive** — no mail, no contact graph, no
local (🟡) layer, and no usable credentials. The browser holds the durable data;
the server is a stateless in-RAM relay to IMAP/SMTP. Motivation: minimize
custodial liability for other people's private data.

This is the **only** mode. The legacy server-cache ("normal") mode and its
flag-gating (`localStorage.zeroState`) have been **removed** — there is no
off-state and no server fallback. `isZeroState()` is gone; the client data layer
(`local-first.ts` / `relayPost`) is the single path. The only server routes that
remain are the ones that need genuine server state and never touch other people's
mail: auth/session, the admin approval panel, account preferences, link-preview.

What the server still keeps on disk: the `accounts` table (email, IMAP host/port,
status, prefs) — needed for the session + admin approval gate — and the shared
`avatar_cache` (public logos). Critically, `app_password_enc` holds only a
constant, non-secret placeholder (`ZERO_STATE_PLACEHOLDER`); the relay
authenticates **only** with the credentials the browser ships per request
(`accountForRequest` throws if none are sent — it never falls back to a stored
secret, because none exists). The mail tables are still *defined* in the shared
`schema.ts` (the browser's OPFS DB uses the same schema) but are **never written**
on the server.

## The load-bearing idea

Don't port the sync engine to the browser. Split **processing vs persistence**:

- The existing engine (`sync.ts`, `serialize.ts`, `send.ts`, the security-sensitive
  HTML sanitizer in `messageDTO`) keeps running **on the server, unchanged**, but
  against an in-`:memory:` SQLite that is **discarded each request**.
- The **browser** holds the real persistent DB (OPFS SQLite).

This is enabled by a request-scoped DB: `src/lib/db/index.ts` exports `db` as a
`Proxy` resolving each access against an `AsyncLocalStorage`-scoped DB (or the disk
singleton as fallback). `runWithDb(memDb, fn)` routes all of `queries.ts` (and thus
the whole engine) at the in-RAM DB. `createMemoryDb()` builds one (FK OFF, so the
relay can hydrate partial "reconcile stubs").

## Request shape: hydrate → run → stream → forget

1. Client sends the rows it holds (cursors, tombstones, stubs, thread/message
   context) **plus its credentials**.
2. Relay hydrates a `:memory:` DB, runs the existing engine function.
3. Relay returns the delta / DTOs / updated rows.
4. Client persists into OPFS. Relay closes the `:memory:` DB — nothing on disk.

**Stable identity:** the engine mints random ids per `:memory:` session, so the
relay **re-keys** every returned row to a deterministic id (`sha1(accountId + type
+ naturalKey)` — contact↔email, thread↔thread_key, message↔message_id) and fixes
FK refs. The client DB runs **FK OFF** (matching the relay's `:memory:` DB, so it can
hold partial reconcile stubs) and upserts with `ON CONFLICT(id) DO UPDATE` — never
`INSERT OR REPLACE`. Two reasons, both load-bearing: REPLACE deletes-then-inserts, so
(a) it would clobber a full stored row with a body-less stub that shares its id (the
in-place `DO UPDATE` only touches the columns the incoming row carries), and (b) were
FK ever turned back ON, the delete step would cascade away children. The upsert SQL
also groups rows by their exact column set, so a heterogeneous batch never NULLs a
column a row simply omitted.

## Client layer (`src/lib/client/`)

- `db/sqlite.worker.ts` — OPFS SQLite (`@sqlite.org/sqlite-wasm`, **SAHPool VFS**,
  no COOP/COEP needed). Applies the shared `db/schema.ts` + `db/migrations.ts`
  (`ADDITIVE_COLUMNS`, used by both server `migrate()` and the worker). Ops:
  init/exec/all/upsert/wipe. WASM served from `public/sqlite3.wasm`.
- `db/client-db.ts` — promisified RPC to the worker (`initClientDb`, `clientExec`,
  `clientAll`, `clientUpsert`, `clientWipe`).
- `db/reads.ts` — browser equivalents of `queries.ts` reads (mirrored SQL).
- `sync.ts` — `runClientSync()` (the read/write sync loop).
- `local-first.ts` — per-action local-first implementations.
- `relay.ts` — `relayPost(url, payload)` attaches `creds` to every relay call.
- `creds.ts` — browser-held credentials (set on login, cleared on logout).
- `attachments.ts` — `fetchAttachmentBlob()` (data path; UI wiring pending).

`src/lib/client/api.ts` is the single seam: each method is local-first when the
flag is on (dynamic-imports `local-first`, falls back to the server route).

## Relay endpoints (`src/app/api/sync/`)

All use `accountForRequest(account, creds)` (`src/lib/imap/relay-creds.ts`) so the
mailbox credentials come from the browser, not the server.

| endpoint | does |
|---|---|
| `relay-spike` | sync (incremental new mail + reconcile flag/expunge via uploaded stubs) |
| `relay-thread` | open a thread: `openThread` (fetch missing bodies) + serialize with server `messageDTO` |
| `relay-action` | flag · seen (contact/thread) · inbox/archive (contact/thread) · delete (message/thread/contact) |
| `relay-send` | reply (SMTP + append-to-Sent) |
| `relay-compose` | new conversation |
| `relay-forward` | forward |
| `relay-attachment` | fetch one attachment part from IMAP |

## What runs in zero-state today

- **Read:** contacts, groups, a contact's topics, opening a thread (messages +
  bodies). All from OPFS / relay.
- **Write:** 🟡 state (pin/mute/snooze/alias/silentBcc — pure local), star, mark
  read/unread, archive, delete (message/thread/contact), send, compose, forward.
- **Credentials:** in the browser; login persists only a placeholder server-side.

## Testing / maintenance

Just log in and use the app — there is no mode to enable. `/zero-state` is now a
maintenance page only: it shows whether browser creds are present and offers
**Wipe local DB** / **Clear stored credentials** / **Diagnose** (dumps the OPFS
store's shape). Credentials move into the browser on login automatically.

Attachments are handled: `resolveAttachmentBlobs` (in `local-first.ts`) rewrites
the `messageDTO` attachment-chip + inline `cid:` URLs from the server sentinel
form (`/api/messages/{id}/attachments/{i}`) into blob URLs fetched through
`relay-attachment` (which reads the part from IMAP). The old disk-backed GET route
has been deleted.

## Remaining work

- ~~**Strict CSP**~~ — DONE. `src/middleware.ts` sets a per-request nonce-based CSP
  (`buildCsp`); the nonce is forwarded on the request headers so Next stamps its own
  scripts, and `layout.tsx` reads `x-nonce` for the inline boot script. Directives
  allow exactly what the app needs: `'wasm-unsafe-eval'` (OPFS SQLite), `worker-src
  'self' blob:`, `img-src … https:` (avatars + opted-in remote email images),
  `style-src 'unsafe-inline'` (React + sanitized email inline styles). Verified in a
  production build: the CSP-header nonce matches the nonce on every emitted `<script>`.
- **SharedWorker** — one OPFS connection across tabs (SAHPool is exclusive per tab).
- **Endpoint naming** — the relay routes still carry spike-era names
  (`relay-spike`, `relay-*`); rename to canonical (`relay-spike` → `/api/sync`, etc.).
- **Further server minimization (optional)** — prefs could move to the browser
  (loses cross-device sync) and the admin approval gate could become an
  email allowlist, eliminating the per-user `accounts` row entirely. Deferred:
  current scope keeps the `accounts` row + server-synced prefs.
