// The single, isomorphic error contract shared by the server, the Edge
// middleware, and the browser. This file is the source of truth for *what an
// error is* across the whole stack.
//
// HARD RULE — keep this file dependency-free: no `next/*`, no `node:*`, no
// browser-only globals. It must import cleanly in the Edge runtime, in Node
// route handlers, and in the browser bundle. Anything framework-specific lives
// in `./server.ts` (Node/Edge) or `../client/errors.ts` (browser).
//
// For AI agents maintaining this codebase: to add a new failure mode, add ONE
// entry to ERROR_CODES below. Do not invent ad-hoc `{ error: "..." }` shapes in
// route handlers — throw an `AppError` with a registered code instead. Existing
// codes are a public contract: never rename or repurpose one (clients branch on
// them); only add.

/**
 * Coarse classification of every error in the system. The category decides the
 * default HTTP status, whether the error is retryable, and how loudly we log it
 * (expected vs. unexpected). It is also surfaced on the wire so clients can
 * branch without parsing human-readable messages.
 */
export type ErrorCategory =
  | "validation" // caller sent bad input; they can fix it and retry
  | "auth" // not authenticated or not authorized
  | "rate_limit" // throttled; retry after a delay
  | "not_found" // the addressed resource does not exist
  | "conflict" // the request conflicts with current state
  | "upstream" // a dependency (IMAP/SMTP/remote host) failed
  | "timeout" // an operation exceeded its time budget
  | "network" // CLIENT-ONLY: couldn't reach the server at all
  | "server" // our own unexpected failure / bug
  | "unknown"; // genuinely unclassified

/**
 * The five buckets the client UI reacts on (per the product spec). Every
 * `ErrorCategory` collapses into exactly one of these via {@link toClientClass}.
 * Keep this list stable — UI code switches on it exhaustively.
 */
export type ClientErrorClass = "network" | "validation" | "auth" | "server" | "unknown";

/** Definition of one registered error code. */
interface ErrorCodeDef {
  category: ErrorCategory;
  /** Default HTTP status for this code (0 = client-only, never sent over HTTP). */
  status: number;
  /** Default user-safe message (Hebrew — the app's UI language). Never contains
   *  internal detail; safe to show to any caller. */
  message: string;
  /** Whether a caller may sensibly retry the same request unchanged. */
  retryable: boolean;
}

// ── The code registry ────────────────────────────────────────────────────────
// The keys are the stable machine codes that travel on the wire. They are a
// contract with every client; add freely, never rename or remove.
export const ERROR_CODES = {
  // — validation —
  VALIDATION: {
    category: "validation",
    status: 400,
    message: "הקלט אינו תקין.",
    retryable: false,
  },
  PAYLOAD_TOO_LARGE: {
    category: "validation",
    status: 413,
    message: "הבקשה גדולה מדי.",
    retryable: false,
  },

  // — auth —
  AUTH_REQUIRED: {
    category: "auth",
    status: 401,
    message: "לא מחובר.",
    retryable: false,
  },
  AUTH_INVALID: {
    category: "auth",
    status: 401,
    message: "פרטי ההתחברות שגויים.",
    retryable: false,
  },
  ACCOUNT_PENDING: {
    category: "auth",
    status: 403,
    message: "החשבון ממתין לאישור מנהל.",
    retryable: false,
  },
  ACCOUNT_SUSPENDED: {
    category: "auth",
    status: 403,
    message: "החשבון הושעה על ידי מנהל.",
    retryable: false,
  },
  FORBIDDEN: {
    category: "auth",
    status: 403,
    message: "אין הרשאה לפעולה זו.",
    retryable: false,
  },

  // — not found / conflict —
  NOT_FOUND: {
    category: "not_found",
    status: 404,
    message: "הפריט המבוקש לא נמצא.",
    retryable: false,
  },
  CONFLICT: {
    category: "conflict",
    status: 409,
    message: "הפעולה מתנגשת עם המצב הנוכחי.",
    retryable: false,
  },

  // — rate limit —
  RATE_LIMITED: {
    category: "rate_limit",
    status: 429,
    message: "יותר מדי בקשות. נסו שוב בעוד רגע.",
    retryable: true,
  },

  // — upstream (IMAP/SMTP/remote) —
  UPSTREAM_IMAP: {
    category: "upstream",
    status: 502,
    message: "שגיאה בתקשורת עם שרת הדואר.",
    retryable: true,
  },
  UPSTREAM_SMTP: {
    category: "upstream",
    status: 502,
    message: "שליחת ההודעה נכשלה. נסו שוב.",
    retryable: true,
  },
  UPSTREAM: {
    category: "upstream",
    status: 502,
    message: "שירות חיצוני אינו זמין כעת.",
    retryable: true,
  },
  TIMEOUT: {
    category: "timeout",
    status: 504,
    message: "הפעולה ארכה זמן רב מדי. נסו שוב.",
    retryable: true,
  },

  // — our side —
  INTERNAL: {
    category: "server",
    status: 500,
    message: "אירעה שגיאה בלתי צפויה.",
    retryable: true,
  },

  // — CLIENT-ONLY (status 0; produced in the browser, never returned by a route) —
  NETWORK: {
    category: "network",
    status: 0,
    message: "אין חיבור לרשת. בודקים את החיבור ומנסים שוב.",
    retryable: true,
  },
  UNKNOWN: {
    category: "unknown",
    status: 500,
    message: "אירעה שגיאה.",
    retryable: true,
  },
} as const satisfies Record<string, ErrorCodeDef>;

/** Every registered, stable machine code. */
export type ErrorCode = keyof typeof ERROR_CODES;

/** The on-the-wire JSON shape of any error response.
 *
 *  BACKWARD COMPATIBILITY: the `error` string field is the *original* contract
 *  the whole app already reads — it stays first-class and always present. The
 *  `code`/`category`/`requestId` fields are purely additive; older clients ignore
 *  them, newer clients branch on `code`. Never remove `error`. */
export interface ErrorWire {
  /** User-safe human message (Hebrew). The legacy field — always present. */
  error: string;
  /** Stable machine code; the primary thing clients should branch on. */
  code: ErrorCode;
  /** Coarse classification (mirrors the code's category). */
  category: ErrorCategory;
  /** Correlation id; matches a structured server log line for debugging. */
  requestId?: string;
  /** Seconds to wait before retrying (also sent as the `Retry-After` header). */
  retryAfterSec?: number;
  /** Optional, ALWAYS user-safe structured detail (e.g. which field failed).
   *  Never put internal/system information here. */
  details?: Record<string, unknown>;
}

/** Map a fine-grained category to the coarse class the client UI reacts on. */
export function toClientClass(category: ErrorCategory): ClientErrorClass {
  switch (category) {
    case "network":
      return "network";
    case "auth":
      return "auth";
    case "validation":
    case "not_found":
    case "conflict":
      return "validation";
    case "rate_limit":
    case "upstream":
    case "timeout":
    case "server":
      return "server";
    case "unknown":
    default:
      return "unknown";
  }
}

/** Pick a registered code from an HTTP status (best-effort) for responses that
 *  predate this system or come from outside it (so even a legacy `{ error }`
 *  body still classifies). */
export function codeFromStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return "VALIDATION";
    case 401:
      return "AUTH_REQUIRED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 413:
      return "PAYLOAD_TOO_LARGE";
    case 429:
      return "RATE_LIMITED";
    case 502:
      return "UPSTREAM";
    case 504:
      return "TIMEOUT";
    default:
      if (status >= 500) return "INTERNAL";
      if (status >= 400) return "VALIDATION";
      return "UNKNOWN";
  }
}

/** Options accepted by the {@link AppError} constructor. */
export interface AppErrorOptions {
  /** A user-safe message overriding the code's default. */
  message?: string;
  /** Override the default HTTP status for this code. */
  status?: number;
  /** Override the category (rare — normally derived from the code). */
  category?: ErrorCategory;
  /** Seconds until a retry is sensible (rate limits / transient upstream). */
  retryAfterSec?: number;
  /** The underlying error/value. NEVER serialized to clients — logs only. */
  cause?: unknown;
  /** Extra context for STRUCTURED LOGS only (never sent to the client). */
  context?: Record<string, unknown>;
  /** User-safe structured detail that MAY be sent to the client. */
  details?: Record<string, unknown>;
}

/**
 * The one error type the whole stack throws and catches. It is isomorphic: the
 * server throws it from route handlers, the client constructs it from a failed
 * response, and both classify it the same way via {@link code}/{@link category}.
 *
 * It extends `Error`, so every existing `catch (e) { e.message }` path keeps
 * working unchanged — `message` is always the user-safe string.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSec?: number;
  /** Internal only — never crosses the wire. */
  readonly context?: Record<string, unknown>;
  /** User-safe — may cross the wire. */
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, opts: AppErrorOptions = {}) {
    const def = ERROR_CODES[code];
    super(opts.message ?? def.message, { cause: opts.cause });
    this.name = "AppError";
    this.code = code;
    this.category = opts.category ?? def.category;
    this.status = opts.status ?? def.status;
    this.retryable = def.retryable;
    this.retryAfterSec = opts.retryAfterSec;
    this.context = opts.context;
    this.details = opts.details;
  }

  /** Coarse class the client UI reacts on. */
  get clientClass(): ClientErrorClass {
    return toClientClass(this.category);
  }

  /** Serialize to the wire shape. The `cause`/`context` are deliberately
   *  dropped — they may contain sensitive internal detail. */
  toWire(requestId?: string): ErrorWire {
    return {
      error: this.message,
      code: this.code,
      category: this.category,
      ...(requestId ? { requestId } : {}),
      ...(this.retryAfterSec ? { retryAfterSec: this.retryAfterSec } : {}),
      ...(this.details ? { details: this.details } : {}),
    };
  }

  static is(e: unknown): e is AppError {
    return e instanceof AppError;
  }

  /**
   * Normalize ANY thrown value into an AppError. Already-AppErrors pass through;
   * everything else becomes an opaque INTERNAL error so a raw message/stack from
   * a bug can never leak to a client. The original value is preserved as `cause`
   * for logging.
   */
  static from(e: unknown, fallbackCode: ErrorCode = "INTERNAL"): AppError {
    if (AppError.is(e)) return e;
    return new AppError(fallbackCode, { cause: e });
  }

  /** Reconstruct from a wire object (used by the client). */
  static fromWire(wire: Partial<ErrorWire>, status: number): AppError {
    const code: ErrorCode =
      wire.code && wire.code in ERROR_CODES ? wire.code : codeFromStatus(status);
    return new AppError(code, {
      message: wire.error,
      status: status || undefined,
      category: wire.category,
      retryAfterSec: wire.retryAfterSec,
      details: wire.details,
      context: wire.requestId ? { requestId: wire.requestId } : undefined,
    });
  }
}
