# Error handling

A unified, end-to-end error model: the server, the Edge middleware, and the
browser all describe an error the same way, classify it the same way, and log it
the same way. This document is the contract. **AI agents maintaining this
codebase: read this before adding an error path.**

## The one rule

Never invent an ad-hoc `{ error: "..." }` shape in a route handler, and never let
a raw `err.message`/stack reach a client. Throw an `AppError` with a **registered
code**; the central handler does the rest (status, safe body, logging,
correlation id).

## Files

| File | Runtime | Responsibility |
| --- | --- | --- |
| [`src/lib/errors/contract.ts`](../src/lib/errors/contract.ts) | isomorphic | Source of truth: `ErrorCategory`, the `ERROR_CODES` registry, the `AppError` class, the `ErrorWire` shape, classification helpers. **Dependency-free** — runs in Edge, Node, and the browser. |
| [`src/lib/errors/logger.ts`](../src/lib/errors/logger.ts) | server | Structured JSON-per-line logging with levels. |
| [`src/lib/errors/server.ts`](../src/lib/errors/server.ts) | Node/Edge | The centralized handler: `withRoute`, `toErrorResponse`, plus producers `fail`, `requireAccount`, `parseBody`. |
| [`src/lib/client/errors.ts`](../src/lib/client/errors.ts) | browser | `ApiError`, `classifyError`, `withRetry`, and reaction helpers. |

## The wire contract

Every error response is JSON of shape [`ErrorWire`](../src/lib/errors/contract.ts):

```jsonc
{
  "error": "שליחת ההודעה נכשלה. נסו שוב.", // user-safe message — the LEGACY field, always present
  "code": "UPSTREAM_SMTP",                  // stable machine code — branch on this
  "category": "upstream",                   // coarse classification
  "requestId": "8f3c…",                     // matches a server log line
  "retryAfterSec": 12                        // present when retryable (also the Retry-After header)
}
```

**Backward compatibility is load-bearing.** The `error` string is the original
contract the whole app already reads (`data.error`). It stays first-class and
always present. `code`/`category`/`requestId` are purely additive — old clients
ignore them, new clients branch on `code`. The `x-request-id` response header
carries the same id on success *and* failure.

## Server: writing a route

```ts
import { NextResponse } from "next/server";
import { AppError } from "@/lib/errors/contract";
import { withRoute, requireAccount, parseBody } from "@/lib/errors/server";

export const POST = withRoute(async (req) => {
  const account = requireAccount(await requireActiveAccount()); // throws AUTH_*
  const input = await parseBody(req, schema);                   // throws VALIDATION

  if (somethingMissing) throw new AppError("NOT_FOUND", { message: "…" });

  try {
    return NextResponse.json(await doUpstreamWork());
  } catch (e) {
    if (AppError.is(e)) throw e;                  // intentional errors pass through
    throw new AppError("UPSTREAM_IMAP", { cause: e }); // raw failure → safe + logged
  }
});
```

- `withRoute` wraps the handler: it assigns a `requestId`, catches everything,
  maps it to a safe response, and logs. **Unexpected** errors (`server`,
  `upstream`, `timeout`, `unknown`) log at `error` with the stack; **expected**
  ones (`validation`, `auth`, `rate_limit`, …) log at `info`.
- `cause` and `context` on an `AppError` are **never serialized** — they exist
  only for the structured log. This is how internal detail (an IMAP host, an auth
  reason) stays out of the client response.
- A Zod error or an abort/timeout that bubbles up is normalized automatically
  (`VALIDATION` / `TIMEOUT`), so even an unconverted route degrades safely.

Existing routes that still return `{ error }` manually keep working — migrate
them to `withRoute` opportunistically; nothing forces a big-bang rewrite.

## Client: reacting to an error

`api.ts`/`relay.ts` already throw an `ApiError` carrying the server's `code` and
`category`. In a `catch`, classify into one of five buckets and react:

```ts
import { classifyError } from "@/lib/client/errors";

try {
  await api.send(input);
} catch (e) {
  const err = classifyError(e); // { class, message, retryable, retryAfterSec, requestId, code }
  switch (err.class) {
    case "network":    showOfflineBanner(); break;       // also flips the global offline store
    case "auth":       /* api.ts already redirected on 403 */ break;
    case "validation": setFieldError(err.message); break;
    case "server":     setBanner(err.message); break;     // retryable; offer "try again"
    case "unknown":    setBanner(err.message); break;
  }
}
```

`classifyError` understands `ApiError`, a `fetch` `TypeError` ("Failed to
fetch" → `network`), an `AbortSignal.timeout` abort (→ `network`), and any other
`Error` (→ `unknown`).

### Retries

`withRetry` runs an operation with bounded exponential backoff + full jitter,
retrying **only** errors the contract marks retryable, and honoring a server
`Retry-After` exactly:

```ts
const data = await withRetry(() => api.contacts(q));        // idempotent read
```

Only wrap **idempotent** work. A non-idempotent send must not be blindly
retried — a timeout/429 may have already been delivered upstream.

## Adding a new failure mode

Add **one** entry to `ERROR_CODES` in `contract.ts` (category, status, default
user-safe Hebrew message, retryable). That's the whole change — the server
mapping, client classification, and logging all derive from it.

Codes are a public contract: **add freely, never rename or repurpose** an
existing one (clients branch on them).
