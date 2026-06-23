// English message dictionary — the single source of truth for message keys.
// he.ts must provide a translation for every key here (enforced by the type).
export const en = {
  // ── common ──
  "app.name": "DumbEmail",
  "common.loading": "Loading…",
  "common.retry": "Try again",
  "common.loadFailed": "Failed to load",
  "common.close": "Close",
  "common.logout": "Log out",
  "common.back": "Back",
  "common.you": "(you)",
  "common.noSubject": "(no subject)",
  "common.messages": "{count} messages",

  // ── login ──
  "login.tagline": "Your mail, as chats. Sign in with your email and App Password.",
  "login.email": "Email address",
  "login.password": "App Password",
  "login.advanced": "Advanced IMAP settings (optional)",
  "login.invalidPort": "Invalid IMAP port (1–65535)",
  "login.submit": "Sign in",
  "login.failed": "Sign-in failed",
  "login.gmailHelp":
    "On Gmail, create an App Password under Google Account → Security → 2-Step → App passwords. The password is stored encrypted and used only to connect to your mailbox.",

  // ── pending / suspended ──
  "pending.title": "Awaiting approval",
  "pending.body":
    "Your account was created and is waiting for the administrator's approval. Once approved, your mail will sync automatically.",
  "suspended.title": "Account suspended",
  "suspended.body": "Access to this account has been suspended by the administrator.",

  // ── admin ──
  "admin.title": "User management",
  "admin.pendingCount": "{count} accounts awaiting approval.",
  "admin.nonePending": "No accounts are awaiting approval.",
  "admin.gateHint":
    "An approved account can sync and send; pending/suspended is blocked.",
  "admin.approve": "Approve",
  "admin.suspend": "Suspend",
  "admin.toPending": "Move to pending",
  "admin.status.active": "Approved",
  "admin.status.pending": "Awaiting approval",
  "admin.status.suspended": "Suspended",
  "admin.status.error": "Error",
  "admin.meta": "Created {created} · last sync {sync}",
  "admin.empty": "No accounts yet.",
  "admin.updateFailed": "Update failed",

  // ── settings (theme + language) ──
  "settings.title": "Settings",
  "settings.theme": "Theme",
  "settings.language": "Language",
  "lang.system": "Device default",
  "lang.he": "עברית",
  "lang.en": "English",
  "theme.midnight": "Midnight blue",
  "theme.forest": "Forest green",
  "theme.plum": "Plum purple",
  "theme.light": "Light",

  // ── threads list / shared media ──
  "threads.empty": "No conversations with this contact.",
  "threads.sharedMedia": "Shared media",
  "threads.noMedia":
    "No media yet. Files appear here after you open the conversations that contain them.",
  "threads.image": "Image",
  "threads.file": "File",

  // ── time (date separators / list stamps) ──
  "time.today": "Today",
  "time.yesterday": "Yesterday",
} as const;

export type MessageKey = keyof typeof en;
export type Messages = Record<MessageKey, string>;
