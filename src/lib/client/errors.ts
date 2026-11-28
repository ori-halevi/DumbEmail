"use client";

// Browser-side error handling. Mirrors the server contract: a failed response is
// turned into an `ApiError` carrying the same `code`/`category` the server sent,
// and ANY thrown value (a fetch network failure, an abort/timeout, a bug) can be
// classified into one of the five buckets the UI reacts on: network, validation,
// auth, server, unknown.
//
// This is the client counterpart of `../errors/contract.ts` and `../errors/
// server.ts`. It imports ONLY the isomorphic contract, so there's no cycle with
// `api.ts` (which re-exports `ApiError` from here for back-compat).

import {
  AppError,
  type ClientErrorClass,
  type ErrorCode,
  type ErrorWire,
  codeFromStatus,
  toClientClass,
} from "../errors/contract";

/**
 * A failed HTTP response surfaced to the UI. Extends `Error` (so every existing
 * `catch (e) { e.message }` keeps working) and carries the server's machine
 * `code` + `category` plus `status`/`retryAfterSec` so callers can branch
 * precisely. Build it with {@link ApiError.fromResponse}.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly category: ErrorWire["category"];
  readonly retryAfterSec?: number;
  readonly requestId?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    opts: {
      code?: ErrorCode;
      category?: ErrorWire["category"];
      retryAfterSec?: number;
      requestId?: string;
      details?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = opts.code ?? codeFromStatus(status);
    this.category = opts.category ?? AppError.fromWire({ code: this.code }, status).category;
    this.retryAfterSec = opts.retryAfterSec;
    this.requestId = opts.requestId;
    this.details = opts.details;
  }

  /** The coarse class the UI switches on. */
  get clientClass(): ClientErrorClass {
    return toClientClass(this.category);
  }

  get retryable(): boolean {
    return AppError.fromWire({ code: this.code }, this.status).retryable;
  }

  /**
   * Build from a failed `Response` + its already-parsed JSON body. Understands
   * BOTH the new structured wire (`{ error, code, category, ... }`) and the
   * legacy `{ error: "..." }` shape (classified from the HTTP status), so it works
   * against old and new routes alike.
   */
  static fromResponse(res: Response, body: unknown): ApiError {
    const wire = (body ?? {}) as Partial<ErrorWire>;
    const headerRetry = Number(res.headers.get("retry-after") ?? "");
    const retryAfterSec =
      wire.retryAfterSec ?? (Number.isFinite(headerRetry) && headerRetry > 0 ? headerRetry : undefined);
    // Only a STRING is a message. A body that nests an object under `error`
    // (a route that wrapped it twice, a proxy with its own envelope) otherwise
    // reached the toast as the literal text "[object Object]".
    const message =
      typeof wire.error === "string" && wire.error ? wire.error : `שגיאה (${res.status})`;
    return new ApiError(message, res.status, {
      code: wire.code,
      category: wire.category,
      retryAfterSec,
      requestId: wire.requestId ?? res.headers.get("x-request-id") ?? undefined,
      details: wire.details,
    });
  }
}
