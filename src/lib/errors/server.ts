// Server-side error handling: the ONE place internal errors become HTTP
// responses. It maps any thrown value to a safe `ErrorWire` body + status,
// attaches a correlation id, and logs the full internal detail — so a route
// handler never has to think about leaking a stack trace or an upstream message.
//
// Usage in a route handler — wrap it and just throw `AppError`s:
//
//   export const POST = withRoute(async (req) => {
//     const account = requireAccount(await requireActiveAccount());
//     const body = parseJson(await req.text(), schema);   // throws VALIDATION
//     ...
//     return NextResponse.json({ ok: true });
//   });
//
// Anything thrown — an AppError, a Zod error, a raw IMAP failure, a bug — is
// caught centrally, classified, logged with a requestId, and returned as the
// stable wire shape. Expected errors (validation/auth/rate_limit) log at info;
// unexpected ones (server/upstream/unknown) log at error WITH the stack.

import { NextResponse } from "next/server";
import type { ZodError, ZodType } from "zod";
import { AppError, type ErrorCode, type ErrorWire } from "./contract";
import { log } from "./logger";

/** A correlation id tying a client-visible error to its server log line. */
export function newRequestId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  // Fallback for runtimes without Web Crypto (shouldn't happen on Node 18+/Edge).
  return `req_${new Date().getTime().toString(36)}`;
}

/** True for categories that represent OUR failure (or a dependency's), worth an
 *  error-level log with a stack. Expected client errors stay at info. */
function isUnexpected(err: AppError): boolean {
  return (
    err.category === "server" ||
    err.category === "upstream" ||
    err.category === "timeout" ||
    err.category === "unknown"
  );
}

/**
 * Convert any thrown value into a JSON error `Response`. The single mapping from
 * internal error → external response. Logs the full internal detail (cause,
 * stack, context) and returns ONLY the safe wire shape to the caller.
 */
export function toErrorResponse(err: unknown, requestId: string, route?: string): NextResponse {
  const appErr = normalize(err);
  const wire: ErrorWire = appErr.toWire(requestId);

  const fields = {
    requestId,
    code: appErr.code,
    category: appErr.category,
    status: appErr.status,
    ...(route ? { route } : {}),
    ...(appErr.context ?? {}),
  };
  if (isUnexpected(appErr)) {
    // Pass the original error so the logger captures its stack — this is where a
    // real bug or an upstream IMAP/SMTP failure leaves a debuggable trail.
    log.error(`request failed: ${appErr.code}`, fields, appErr.cause ?? appErr);
  } else {
    log.info(`request rejected: ${appErr.code}`, fields);
  }

  const res = NextResponse.json(wire, { status: appErr.status || 500 });
  res.headers.set("x-request-id", requestId);
  if (appErr.retryAfterSec) res.headers.set("Retry-After", String(appErr.retryAfterSec));
  return res;
}

/** Normalize unknown → AppError, special-casing the error types we know about so
 *  they classify correctly instead of collapsing to an opaque INTERNAL. */
function normalize(err: unknown): AppError {
  if (AppError.is(err)) return err;
  // A Zod validation error → a user-safe VALIDATION (first issue as the message).
  if (isZodError(err)) {
    const issue = err.issues[0];
    return new AppError("VALIDATION", {
      message: issue?.message,
      cause: err,
      details: issue?.path?.length ? { field: issue.path.join(".") } : undefined,
    });
  }
  // A fetch/abort timeout bubbling up from an upstream call.
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return new AppError("TIMEOUT", { cause: err });
  }
  // Anything else is, by definition, unexpected — keep its detail in `cause` for
  // logs, expose nothing.
  return new AppError("INTERNAL", { cause: err });
}

function isZodError(e: unknown): e is ZodError {
  return (
    e instanceof Error &&
    e.name === "ZodError" &&
    Array.isArray((e as { issues?: unknown }).issues)
  );
}

/** A Next.js App Router route handler. `R` keeps the request type the handler
 *  declares (`Request` or Next's `NextRequest`); `C` is the route context (e.g.
 *  `{ params }` for dynamic segments). */
type RouteHandler<R extends Request, C> = (req: R, ctx: C) => Promise<Response> | Response;

/**
 * Wrap a route handler with centralized error handling + a per-request id. The
 * handler can `throw new AppError(...)` (or let any error bubble) and get a
 * consistent, safe response. On success the request id is echoed back as
 * `x-request-id` so a client can quote it when reporting a problem.
 */
export function withRoute<R extends Request = Request, C = unknown>(
  handler: RouteHandler<R, C>,
): RouteHandler<R, C> {
  return async (req: R, ctx: C): Promise<Response> => {
    const requestId = newRequestId();
    const route = safePathname(req.url);
    try {
      const res = await handler(req, ctx);
      // Echo the id even on success — useful when a 2xx still surprised the user.
      if (res instanceof NextResponse || res instanceof Response) {
        try {
          res.headers.set("x-request-id", requestId);
        } catch {
          /* immutable headers (rare) — ignore */
        }
      }
      return res;
    } catch (err) {
      return toErrorResponse(err, requestId, route);
    }
  };
}

function safePathname(url: string): string | undefined {
  try {
    return new URL(url).pathname;
  } catch {
    return undefined;
  }
}

// ── Helpers route handlers use to PRODUCE typed errors ───────────────────────

/** Throw a typed AppError. A terse alternative to `throw new AppError(...)`. */
export function fail(code: ErrorCode, opts?: ConstructorParameters<typeof AppError>[1]): never {
  throw new AppError(code, opts);
}

/**
 * Turn the `requireActiveAccount()` gate result into either the account or a
 * thrown AppError, so a wrapped handler can write:
 *   const account = requireAccount(await requireActiveAccount());
 * The Hebrew message from the gate is preserved; the code is derived from status.
 */
export function requireAccount<A>(gate: {
  account?: A;
  error?: { status: 401 | 403; message: string };
}): A {
  if (gate.error) {
    const code: ErrorCode =
      gate.error.status === 401
        ? "AUTH_REQUIRED"
        : gate.error.message.includes("הושעה")
          ? "ACCOUNT_SUSPENDED"
          : gate.error.message.includes("ממתין")
            ? "ACCOUNT_PENDING"
            : "FORBIDDEN";
    throw new AppError(code, { message: gate.error.message });
  }
  return gate.account as A;
}

/**
 * Parse + validate a JSON body with a Zod schema, throwing a user-safe
 * VALIDATION error on bad JSON or a failed schema. Returns the typed value.
 */
export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError("VALIDATION", { message: "גוף הבקשה אינו JSON תקין." });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError("VALIDATION", {
      message: issue?.message,
      cause: parsed.error,
      details: issue?.path?.length ? { field: issue.path.join(".") } : undefined,
    });
  }
  return parsed.data;
}
