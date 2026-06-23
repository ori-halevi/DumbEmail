// Cookie-backed session: maps a request to the logged-in account.
import { cookies } from "next/headers";
import { env } from "../env";
import { getAccountById } from "../db/queries";
import type { AccountRow } from "../db/types";
import { signSession, verifySession } from "./token";

const COOKIE = "de_session";

export async function startSession(account: AccountRow): Promise<void> {
  const token = await signSession({ accountId: account.id, email: account.email });
  const store = await cookies();
  store.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: env.sessionTtlHours * 3600,
  });
}

export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE);
}

/** The logged-in account, or null if no/invalid session. */
export async function getSessionAccount(): Promise<AccountRow | null> {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (!token) return null;
  const claims = await verifySession(token);
  if (!claims) return null;
  return getAccountById(claims.accountId) ?? null;
}

/**
 * Guard for endpoints that consume server resources (IMAP/SMTP). Returns the
 * account only if it's logged in AND approved ('active'); otherwise a typed
 * error so the route can answer 401 (no session) or 403 (awaiting approval).
 */
export async function requireActiveAccount(): Promise<
  | { account: AccountRow; error?: undefined }
  | { account?: undefined; error: { status: 401 | 403; message: string } }
> {
  const account = await getSessionAccount();
  if (!account) return { error: { status: 401, message: "לא מחובר" } };
  if (account.status !== "active") {
    return {
      error: { status: 403, message: "החשבון ממתין לאישור מנהל" },
    };
  }
  return { account };
}
