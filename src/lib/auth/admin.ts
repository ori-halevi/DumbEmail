import { isNativeShell } from "../native";

// Who may approve/suspend accounts. The operator lists their own login email(s)
// in ADMIN_EMAILS (comma-separated). An admin email is auto-approved on first
// login so the operator can never lock themselves out of the /admin panel.
function adminEmails(): string[] {
  // The Android build has no operator, and cannot have one: the only person it
  // will ever serve is holding the phone. There is nobody to approve anyone,
  // nothing to moderate, and no second account to see. Emptying the list here
  // rather than at each call site retires the whole concept in one place — the
  // panel, its seven routes, the menu entry and the login bootstrap all read
  // from this.
  //
  // Belt and braces: NodeRuntime never sets ADMIN_EMAILS either, so this is a
  // second lock on a door that is already shut, for the case where some future
  // environment does set it.
  if (isNativeShell()) return [];
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    // Tolerate a stray inline `# comment` in .env (docker compose env_file keeps
    // everything after `=`, so a commented example line would otherwise poison
    // the whole value). An email never contains '#', so this is safe.
    .map((e) => e.split("#")[0].trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return adminEmails().includes(email.trim().toLowerCase());
}

/**
 * Admin authorization gate: an admin EMAIL whose account is also currently usable
 * (active/error — see isAccountUsable). Being in ADMIN_EMAILS is necessary but not
 * sufficient: a SUSPENDED admin loses admin powers, otherwise suspension would be
 * meaningless among admins (a suspended admin could simply suspend whoever
 * suspended them, and the env-derived email grant could never be revoked). The
 * self-suspend guard in the [id] route still prevents an admin from locking
 * *themselves* out. Use this — never bare isAdminEmail — to GATE admin actions;
 * isAdminEmail stays for non-authorization checks (e.g. bootstrap auto-approval on
 * first login, where the account has no settled status yet).
 */
export function isActiveAdmin(
  account: { email?: string | null; status?: string | null } | null | undefined,
): boolean {
  if (!account?.email || !account.status) return false;
  return isAdminEmail(account.email) && isAccountUsable(account.status);
}

/**
 * Did the operator configure ANY admin email? When approval is required but this
 * is false, nobody could ever approve anyone (and /admin is unreachable) — a
 * fresh deploy that forgot ADMIN_EMAILS would be permanently bricked. The login
 * route uses this to bootstrap the very first account instead of dead-locking.
 */
export function hasConfiguredAdmins(): boolean {
  return adminEmails().length > 0;
}

/**
 * Whether an account may consume server resources (IMAP/SMTP) and see the app.
 * 'active' is the approved, healthy state; 'error' means it's approved but the
 * LAST sync hit a transient failure (network blip, provider throttle) — it is
 * still fully usable, and the next good sync clears it back to 'active'. Only the
 * admin-gated states are locked out: 'pending' (awaiting approval) and
 * 'suspended' (blocked). Overloading 'status' for sync health must never gate
 * authorization — otherwise a momentary IMAP hiccup would brick the account.
 */
export function isAccountUsable(status: string): boolean {
  return status === "active" || status === "error";
}

/**
 * Should a brand-new account require admin approval before it can use the server?
 * On by default (the public-URL safety net). Set REQUIRE_APPROVAL=0 to let every
 * new login in immediately (single-user / fully-trusted deployments).
 */
export function requireApproval(): boolean {
  const v = (process.env.REQUIRE_APPROVAL ?? "1").trim().toLowerCase();
  return v !== "0" && v !== "false" && v !== "no";
}
