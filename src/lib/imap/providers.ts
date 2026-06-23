// Auto-detect IMAP host/port from the email domain so the user only needs to
// supply email + app password for common providers.

export interface ImapServer {
  host: string;
  port: number;
  secure: boolean;
}

const KNOWN: Record<string, ImapServer> = {
  "gmail.com": { host: "imap.gmail.com", port: 993, secure: true },
  "googlemail.com": { host: "imap.gmail.com", port: 993, secure: true },
  "outlook.com": { host: "outlook.office365.com", port: 993, secure: true },
  "hotmail.com": { host: "outlook.office365.com", port: 993, secure: true },
  "live.com": { host: "outlook.office365.com", port: 993, secure: true },
  "office365.com": { host: "outlook.office365.com", port: 993, secure: true },
  "yahoo.com": { host: "imap.mail.yahoo.com", port: 993, secure: true },
  "ymail.com": { host: "imap.mail.yahoo.com", port: 993, secure: true },
  "icloud.com": { host: "imap.mail.me.com", port: 993, secure: true },
  "me.com": { host: "imap.mail.me.com", port: 993, secure: true },
  "aol.com": { host: "imap.aol.com", port: 993, secure: true },
  "gmx.com": { host: "imap.gmx.com", port: 993, secure: true },
  "zoho.com": { host: "imap.zoho.com", port: 993, secure: true },
  "walla.co.il": { host: "imap.walla.co.il", port: 993, secure: true },
};

export function detectImapServer(email: string): ImapServer {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  if (KNOWN[domain]) return KNOWN[domain];
  // Sensible default: imap.<domain> over implicit TLS.
  return { host: `imap.${domain}`, port: 993, secure: true };
}

export function isGmail(host: string): boolean {
  return host.includes("gmail") || host.includes("google");
}
