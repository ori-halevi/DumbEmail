// Cookie-backed session: maps a request to the logged-in account(s).
//
// The session can hold several accounts at once with one marked "active". Most
// of the app only cares about the active account, so `getSessionAccount()` keeps
// its single-account signature and every existing route keeps working unchanged.
// The multi-account surface (list / add / switch / remove) sits alongside it.
import { cookies } from "next/headers";
import { env } from "../env";
import { getAccountById } from "../db/queries";
import type { AccountRow } from "../db/types";
import { isAccountUsable } from "./admin";
import { signSession, verifySession, type SessionData } from "./token";

const COOKIE = "de_session";

function cookieOpts() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: env.sessionTtlHours * 3600,
  };
}

async function readSession(): Promise<SessionData | null> {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (!token) return null;
  return verifySession(token);
}

async function writeSession(data: SessionData): Promise<void> {
  const token = await signSession(data);
  const store = await cookies();
  store.set(COOKIE, token, cookieOpts());
}

/**
 * Add an account to the session and make it active (or, if it's the very first
 * login, start a single-account session). Re-adding an account already present
 * just promotes it to active — no duplicates.
 */
export async function addAccountToSession(account: AccountRow): Promise<void> {
  const cur = await readSession();
  const entry = { accountId: account.id, email: account.email };
  const accounts = (cur?.accounts ?? []).filter((a) => a.accountId !== account.id);
  accounts.push(entry);
  await writeSession({ accounts, active: account.id });
}

/** Tear down the whole session (log out of every account). */
export async function clearSession(): Promise<void> {
  const store = await cookies();
  store.delete(COOKIE);
}

/** The active account, or null if no/invalid session. Falls back to the first
 *  still-existing account if the active one was deleted. */
export async function getSessionAccount(): Promise<AccountRow | null> {
  const data = await readSession();
  if (!data) return null;
  // Try the active id first, then any other entry still present in the DB.
  const ids = [data.active, ...data.accounts.map((a) => a.accountId)];
  for (const id of ids) {
    const acct = getAccountById(id);
    if (acct) return acct;
  }
  return null;
}

/** Every logged-in account that still exists, plus which one is active. */
export async function getSessionAccounts(): Promise<{
  accounts: AccountRow[];
  activeId: string;
} | null> {
  const data = await readSession();
  if (!data) return null;
  const accounts = data.accounts
    .map((e) => getAccountById(e.accountId))
    .filter((a): a is AccountRow => !!a);
  if (!accounts.length) return null;
  const activeId = accounts.some((a) => a.id === data.active)
    ? data.active
    : accounts[0].id;
  return { accounts, activeId };
}

/** Make `accountId` the active account. Returns it, or null if it isn't part of
 *  the current session (so the caller can answer 400). */
export async function switchActiveAccount(accountId: string): Promise<AccountRow | null> {
  const data = await readSession();
  if (!data) return null;
  if (!data.accounts.some((a) => a.accountId === accountId)) return null;
  const acct = getAccountById(accountId);
  if (!acct) return null;
  await writeSession({ accounts: data.accounts, active: accountId });
  return acct;
}

/** Remove one account from the session. Returns the now-active account, or null
 *  if that was the last one (the cookie is cleared in that case). */
export async function removeAccountFromSession(
  accountId: string,
): Promise<AccountRow | null> {
  const data = await readSession();
  if (!data) return null;
  const accounts = data.accounts.filter((a) => a.accountId !== accountId);
  if (!accounts.length) {
    await clearSession();
    return null;
  }
  const active = data.active === accountId ? accounts[0].accountId : data.active;
  await writeSession({ accounts, active });
  return getAccountById(active) ?? getAccountById(accounts[0].accountId) ?? null;
}

/** Resolve a logged-in account's id by its email (case-insensitive), or null if
 *  that email isn't part of the CURRENT session. Lets logout / "forget" act on the
 *  exact account the UI named the user, instead of always targeting the active one
 *  — which can differ (another tab moved the active pointer, or a stale render), and
 *  whose mismatch is what made a single-account action hit the wrong mailbox. */
export async function sessionAccountIdByEmail(email: string): Promise<string | null> {
  const data = await readSession();
  if (!data) return null;
  const e = email.trim().toLowerCase();
  const entry = data.accounts.find((a) => a.email.trim().toLowerCase() === e);
  return entry?.accountId ?? null;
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
  // 'error' (a transient sync failure) is still a usable, approved account — only
  // 'pending'/'suspended' are gated. See isAccountUsable for why this matters.
  if (!isAccountUsable(account.status)) {
    const message =
      account.status === "suspended"
        ? "החשבון הושעה על ידי מנהל"
        : "החשבון ממתין לאישור מנהל";
    return { error: { status: 403, message } };
  }
  return { account };
}
