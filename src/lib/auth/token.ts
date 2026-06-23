// Sign/verify the session JWT with jose (HS256).
import { SignJWT, jwtVerify } from "jose";
import { env } from "../env";

export interface SessionClaims {
  accountId: string;
  email: string;
}

function secret(): Uint8Array {
  return new TextEncoder().encode(env.authSecret);
}

export async function signSession(claims: SessionClaims): Promise<string> {
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${env.sessionTtlHours}h`)
    .sign(secret());
}

export async function verifySession(token: string): Promise<SessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, secret());
    if (typeof payload.accountId === "string" && typeof payload.email === "string") {
      return { accountId: payload.accountId, email: payload.email };
    }
    return null;
  } catch {
    return null;
  }
}
