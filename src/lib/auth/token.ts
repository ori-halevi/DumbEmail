// Sign/verify the session JWT with jose (HS256).
//
// The session holds MULTIPLE logged-in accounts at once (Telegram-style multi
// account) plus a pointer to the active one. Old single-account cookies are
// transparently upgraded on read, so existing sessions keep working.
import { SignJWT, jwtVerify } from "jose";
import { env } from "../env";

/** One account the user is logged into. */
export interface SessionEntry {
  accountId: string;
  email: string;
}

/** The whole session: every logged-in account + which one is active. */
export interface SessionData {
  accounts: SessionEntry[];
  /** accountId of the active account (always one of `accounts`). */
  active: string;
}

function secret(): Uint8Array {
  return new TextEncoder().encode(env.authSecret);
}

export async function signSession(data: SessionData): Promise<string> {
  return new SignJWT({ accounts: data.accounts, active: data.active })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${env.sessionTtlHours}h`)
    .sign(secret());
}

function isEntry(v: unknown): v is SessionEntry {
  return (
    !!v &&
    typeof v === "object" &&
    typeof (v as SessionEntry).accountId === "string" &&
    typeof (v as SessionEntry).email === "string"
  );
}

export async function verifySession(token: string): Promise<SessionData | null> {
  try {
    // Pin the algorithm to HS256 (what signSession uses). jose already rejects an
    // alg/key-type mismatch with our symmetric key, but an explicit allowlist is
    // defense-in-depth: it can never be tricked into accepting `none` or an
    // attacker-chosen asymmetric alg.
    const { payload } = await jwtVerify(token, secret(), { algorithms: ["HS256"] });

    // New multi-account shape.
    if (Array.isArray(payload.accounts)) {
      const accounts = (payload.accounts as unknown[])
        .filter(isEntry)
        .map((e) => ({ accountId: e.accountId, email: e.email }));
      if (!accounts.length) return null;
      const active =
        typeof payload.active === "string" &&
        accounts.some((a) => a.accountId === payload.active)
          ? payload.active
          : accounts[0].accountId;
      return { accounts, active };
    }

    // Legacy single-account cookie ({ accountId, email }) → upgrade in memory.
    if (typeof payload.accountId === "string" && typeof payload.email === "string") {
      const entry = { accountId: payload.accountId, email: payload.email };
      return { accounts: [entry], active: entry.accountId };
    }

    return null;
  } catch {
    return null;
  }
}
