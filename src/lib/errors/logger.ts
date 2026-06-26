// Structured, dependency-free logging. Emits one JSON object per line so logs
// are greppable and machine-parseable (Docker captures stdout/stderr straight to
// the journal; a log shipper can ingest these as-is). Safe in every runtime
// (Edge/Node/browser) — it only touches `console`.
//
// Keep it minimal: levels, a stable field set, and ONE serialization path. The
// goal is observability without a logging framework dependency in a small
// self-hosted monolith.

export type LogLevel = "debug" | "info" | "warn" | "error";

/** Structured fields attached to a log line. Conventionally includes
 *  `requestId`, `code`, `category`, `route` for request-scoped errors. */
export interface LogFields {
  requestId?: string;
  code?: string;
  category?: string;
  route?: string;
  /** Any additional safe context. */
  [k: string]: unknown;
}

// Below this level nothing is emitted. `debug` is noisy, so default to `info`
// unless explicitly turned up. Read once at module load.
const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN_LEVEL: number =
  LEVEL_ORDER[(process.env.LOG_LEVEL as LogLevel) ?? "info"] ?? LEVEL_ORDER.info;

/** Reduce an arbitrary thrown value to a SAFE, log-friendly summary. Captures the
 *  message + stack for our own diagnostics; this is for LOGS only and must never
 *  be sent to a client. */
function describeError(err: unknown): Record<string, unknown> | undefined {
  if (err == null) return undefined;
  if (err instanceof Error) {
    return {
      errName: err.name,
      errMessage: err.message,
      ...(err.stack ? { stack: err.stack } : {}),
      ...(err.cause !== undefined ? { cause: summarizeCause(err.cause) } : {}),
    };
  }
  return { errMessage: String(err) };
}

function summarizeCause(cause: unknown): unknown {
  if (cause instanceof Error) return { name: cause.name, message: cause.message };
  if (typeof cause === "object") return "[object]"; // avoid dumping nested secrets
  return String(cause);
}

function emit(level: LogLevel, msg: string, fields?: LogFields, err?: unknown): void {
  if (LEVEL_ORDER[level] < MIN_LEVEL) return;
  const line = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...fields,
    ...(err !== undefined ? describeError(err) : {}),
  };
  // One serialized line; `console.error`/`warn` route to stderr where expected.
  const sink = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  try {
    sink(JSON.stringify(line));
  } catch {
    // Circular/unserializable field — fall back to a best-effort plain line so a
    // log call can never itself throw and break a request.
    sink(`{"ts":"${new Date().toISOString()}","level":"${level}","msg":${JSON.stringify(msg)}}`);
  }
}

export const log = {
  debug: (msg: string, fields?: LogFields) => emit("debug", msg, fields),
  info: (msg: string, fields?: LogFields) => emit("info", msg, fields),
  warn: (msg: string, fields?: LogFields, err?: unknown) => emit("warn", msg, fields, err),
  /** Use for unexpected failures — passes the raw error so its stack is captured. */
  error: (msg: string, fields?: LogFields, err?: unknown) => emit("error", msg, fields, err),
};
