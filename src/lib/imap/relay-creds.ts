// Zero-state credential override for the relay endpoints. When the browser
// supplies the mailbox credentials with a request, build a transient AccountRow
// that uses THEM instead of the server-stored app password — so the server never
// needs to keep the secret at rest (the last piece of "the server holds nothing").
// The password is re-encrypted only in memory for getImapAuth()'s decrypt step.
import { NextResponse } from "next/server";
import type { AccountRow } from "../db/types";
import { encrypt } from "../crypto";

export interface ClientCreds {
  password?: string;
  imapHost?: string;
  imapPort?: number;
}

/** The browser ships a map of email→creds (one entry per logged-in mailbox), or
 *  — for back-compat — a single creds object. Either is accepted on the wire. */
export type ClientCredsPayload = ClientCreds | Record<string, ClientCreds> | null | undefined;

/** Resolve the credentials for THIS account out of whatever the browser sent.
 *  A map is keyed by lowercased email (so a multi-account browser sends the right
 *  password for the active mailbox); a bare object is taken as-is (legacy). */
function pickCreds(account: AccountRow, payload: ClientCredsPayload): ClientCreds | null {
  if (!payload || typeof payload !== "object") return null;
  if ("password" in payload && typeof (payload as ClientCreds).password === "string") {
    return payload as ClientCreds;
  }
  const map = payload as Record<string, ClientCreds>;
  return map[account.email?.toLowerCase()] ?? null;
}

// Stored server-side in place of every account's real app password. It decrypts
// to this harmless marker and is NOT a working credential, so the server can
// never connect on its own — the browser supplies the real password per request.
// Single source of truth, shared with the login route.
export const ZERO_STATE_PLACEHOLDER = "__zero_state_browser_held__";

/** Build the AccountRow the relay authenticates with, from the credentials the
 *  browser shipped this request. The server NEVER falls back to a stored secret —
 *  there is none (only the placeholder) — so if the browser sent no usable
 *  password we fail loudly with an actionable message instead of letting IMAP
 *  reject the placeholder as an opaque "Command failed". Keeps the same id so
 *  hydration/rekey scoping stays intact. */
export function accountForRequest(account: AccountRow, payload?: ClientCredsPayload): AccountRow {
  const creds = pickCreds(account, payload);
  if (!creds?.password) {
    throw new Error(
      "אין פרטי התחברות בדפדפן הזה. התנתק/י והתחבר/י מחדש כדי שהאפליקציה תשמור את הסיסמה מקומית (השרת אינו שומר אותה).",
    );
  }
  return {
    ...account,
    app_password_enc: encrypt(creds.password),
    imap_host: creds.imapHost || account.imap_host,
    imap_port: creds.imapPort || account.imap_port,
    auth_type: "password",
  };
}

/** Relay-route guard: resolve the AccountRow from the browser-shipped creds, OR a
 *  clean 401 JSON response when none were sent (e.g. the browser's localStorage was
 *  cleared, leaving a valid session cookie but no password). Without this the raw
 *  throw from accountForRequest — which every relay route calls BEFORE its try —
 *  would surface as an opaque 500; the 401 instead lets the client show the
 *  actionable "log out and back in" message. Usage:
 *    const r = relayAccount(account, body.creds);
 *    if (r.res) return r.res;
 *    const acct = r.acct;
 */
export function relayAccount(
  account: AccountRow,
  payload?: ClientCredsPayload,
): { acct: AccountRow; res?: undefined } | { acct?: undefined; res: NextResponse } {
  try {
    return { acct: accountForRequest(account, payload) };
  } catch (e) {
    const message = e instanceof Error ? e.message : "missing credentials";
    return { res: NextResponse.json({ error: message, code: "AUTH_REQUIRED" }, { status: 401 }) };
  }
}
