// Centralized, typed access to environment configuration.
// Values are read lazily so a missing .env produces a clear error at use-time.

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(
      `Missing required env var ${name}. Copy .env.example to .env (run.bat does this automatically).`,
    );
  }
  return v;
}

export const env = {
  get authSecret(): string {
    return required("AUTH_SECRET");
  },
  get fieldEncryptionKey(): string {
    return required("FIELD_ENCRYPTION_KEY");
  },
  get sessionTtlHours(): number {
    const n = Number(process.env.SESSION_TTL_HOURS ?? "720");
    return Number.isFinite(n) && n > 0 ? n : 720;
  },
  get databasePath(): string {
    return process.env.DATABASE_PATH ?? "./data/dumbemail.db";
  },
  /**
   * When true, IMAP/SMTP TLS certificate validation is skipped. OFF by default
   * (validation on). Only enable for internal servers with self-signed certs —
   * never for public providers, since it exposes the app password to MITM.
   */
  get allowInsecureTls(): boolean {
    const v = (process.env.ALLOW_INSECURE_TLS ?? "").trim().toLowerCase();
    return v === "1" || v === "true" || v === "yes";
  },
  /**
   * Brandfetch credentials for crisp company logos (instead of low-res favicons).
   * Two ways, either is optional — set one:
   *  • BRANDFETCH_CLIENT_ID — Logo API client ID (the `c=` value); free, very high
   *    quota. Preferred when set.
   *  • BRANDFETCH_API_KEY — Brand API Bearer key; richer asset list, but the more
   *    metered product. Used only if no client ID is set.
   * Both unset → the favicon fallback is used.
   */
  get brandfetchClientId(): string | null {
    const v = (process.env.BRANDFETCH_CLIENT_ID ?? "").trim();
    return v || null;
  },
  get brandfetchApiKey(): string | null {
    const v = (process.env.BRANDFETCH_API_KEY ?? "").trim();
    return v || null;
  },
};
