// SMTP host detection, mirroring the IMAP provider map.
export interface SmtpServer {
  host: string;
  port: number;
  secure: boolean; // true = implicit TLS (465); false = STARTTLS (587)
}

const KNOWN: Record<string, SmtpServer> = {
  "gmail.com": { host: "smtp.gmail.com", port: 465, secure: true },
  "googlemail.com": { host: "smtp.gmail.com", port: 465, secure: true },
  "outlook.com": { host: "smtp.office365.com", port: 587, secure: false },
  "hotmail.com": { host: "smtp.office365.com", port: 587, secure: false },
  "live.com": { host: "smtp.office365.com", port: 587, secure: false },
  "office365.com": { host: "smtp.office365.com", port: 587, secure: false },
  "yahoo.com": { host: "smtp.mail.yahoo.com", port: 465, secure: true },
  "ymail.com": { host: "smtp.mail.yahoo.com", port: 465, secure: true },
  "icloud.com": { host: "smtp.mail.me.com", port: 587, secure: false },
  "me.com": { host: "smtp.mail.me.com", port: 587, secure: false },
  "aol.com": { host: "smtp.aol.com", port: 465, secure: true },
  "gmx.com": { host: "mail.gmx.com", port: 465, secure: true },
  "zoho.com": { host: "smtp.zoho.com", port: 465, secure: true },
  "walla.co.il": { host: "smtp.walla.co.il", port: 465, secure: true },
};

export function detectSmtpServer(email: string): SmtpServer {
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return KNOWN[domain] ?? { host: `smtp.${domain}`, port: 587, secure: false };
}
