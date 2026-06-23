// Who may approve/suspend accounts. The operator lists their own login email(s)
// in ADMIN_EMAILS (comma-separated). An admin email is auto-approved on first
// login so the operator can never lock themselves out of the /admin panel.
function adminEmails(): string[] {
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
 * Should a brand-new account require admin approval before it can use the server?
 * On by default (the public-URL safety net). Set REQUIRE_APPROVAL=0 to let every
 * new login in immediately (single-user / fully-trusted deployments).
 */
export function requireApproval(): boolean {
  const v = (process.env.REQUIRE_APPROVAL ?? "1").trim().toLowerCase();
  return v !== "0" && v !== "false" && v !== "no";
}
