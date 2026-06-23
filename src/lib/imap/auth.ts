// Auth seam for IMAP/SMTP. Today the only mode is an App Password (decrypted
// from the account row). This indirection is the door for OAuth2 (XOAUTH2):
// when we add it, only this file changes — every call site already goes through
// getImapAuth() and receives either a pass or an accessToken.
import type { AccountRow } from "../db/types";
import { decrypt } from "../crypto";

export interface ImapAuth {
  user: string;
  pass?: string;
  accessToken?: string;
}

/** Resolve the credentials to authenticate as this account's mailbox. */
export function getImapAuth(account: AccountRow): ImapAuth {
  switch (account.auth_type) {
    case "oauth2":
      // Future: load the refresh token, mint/refresh an access token, return
      // { user, accessToken }. Intentionally unimplemented for now.
      throw new Error("התחברות OAuth עדיין לא נתמכת בחשבון זה.");
    case "password":
    default: {
      let pass: string;
      try {
        pass = decrypt(account.app_password_enc);
      } catch {
        // Key rotated (e.g. .env regenerated) → stored secret is unreadable.
        throw new Error("פג תוקף האימות המאוחסן. התנתק והתחבר מחדש.");
      }
      return { user: account.email, pass };
    }
  }
}

/** SMTP auth shares the same secret as IMAP today (App Password / future token). */
export function getSmtpAuth(account: AccountRow): ImapAuth {
  return getImapAuth(account);
}
