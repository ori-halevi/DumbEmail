// Shared shapes + helpers for user preferences (language + theme). Pure, usable
// on both server (cookie/Accept-Language) and client (navigator).
import { DEFAULT_THEME, isThemeKey, type ThemeKey } from "@/lib/themes";
import { DEFAULT_WALLPAPER, isWallpaperKey, type WallpaperKey } from "@/lib/wallpapers";

export type Locale = "en" | "he";
export type LangPref = Locale | "system";

export const LOCALES: Locale[] = ["en", "he"];
/** The app's mother tongue — used when detection finds neither he nor en. */
export const DEFAULT_LOCALE: Locale = "he";
export const PREFS_COOKIE = "de_prefs";
/** Legacy localStorage key from the pre-i18n theme-only era (migrated on load). */
export const LEGACY_THEME_KEY = "theme";
/** Durable home for the device half; see DEVICE_PREF_KEYS for why it is needed
 *  alongside the cookie. */
export const DEVICE_PREFS_KEY = "de_device_prefs";

/** Allowed background-sync intervals (seconds) offered in Settings. */
export const SYNC_INTERVALS = [30, 60, 180, 300] as const;
export type SyncInterval = (typeof SYNC_INTERVALS)[number];

/** Allowed undo-send window lengths (seconds) offered in Settings. */
export const UNDO_SECONDS = [3, 5, 10, 30] as const;
export type UndoSeconds = (typeof UNDO_SECONDS)[number];

/** Composer default font. "default" = inherit the app font. */
export type ComposeFont = "default" | "sans" | "serif" | "mono";
export const COMPOSE_FONTS: ComposeFont[] = ["default", "sans", "serif", "mono"];

/** Composer default text size (px). 0 = inherit the app default. */
export const COMPOSE_SIZES = [0, 13, 15, 17, 20] as const;
export type ComposeSize = (typeof COMPOSE_SIZES)[number];

/** One saved signature. */
export interface SignatureItem {
  id: string;
  name: string;
  body: string;
}
/** When the active signature is appended: never / only new conversations / every message. */
export type SignatureMode = "off" | "newChat" | "always";

/** The CSS font-family for a composer font choice ("" = inherit). */
export function fontFamilyFor(f: ComposeFont): string {
  switch (f) {
    case "sans":
      return "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
    case "serif":
      return "Georgia, 'Times New Roman', serif";
    case "mono":
      return "ui-monospace, SFMono-Regular, Menlo, monospace";
    default:
      return "";
  }
}

export interface Prefs {
  lang: LangPref;
  theme: ThemeKey;
  /** Chat wallpaper (background texture behind the message bubbles). */
  chatWallpaper: WallpaperKey;
  /** Pull new mail automatically while the app is open. */
  autoSync: boolean;
  /** How often the open list/chat polls for new mail (seconds). */
  syncIntervalSec: SyncInterval;
  /** Play the envelope-rain flourish over the list when a sync brings in mail. */
  syncBurst: boolean;
  /** Enter sends the message — on desktop (mouse/trackpad) composers ONLY; on
   *  touch, Enter is always a newline and the button sends, regardless of this
   *  pref (off → Enter is a newline on desktop too). Any new composer must
   *  route through handleComposerSendKey (components/util/composerSendKeys),
   *  which owns this policy — never honor the raw pref on soft keyboards. */
  enterToSend: boolean;
  /** Auto-load remote images in received mail. Off (default) holds them back so
   *  tracking pixels can't phone home until you reveal them. */
  loadRemoteImages: boolean;
  /** Personal signature appended to the body of new conversations you start. */
  signature: string;
  /** Read receipts — ONE symmetric, WhatsApp/Telegram-style switch (default OFF).
   *  When on: messages you send ask the recipient's client to confirm a read (a real
   *  Disposition-Notification-To header, RFC 8098) AND, reciprocally, when you read
   *  an incoming message that asked for one we auto-send our own MDN back. The deal
   *  is mutual: tell others you read → see when they read (blue ✓✓). When off:
   *  neither direction fires. (Honored only by clients that support MDN, so a missing
   *  ✓✓ never means "unread" — see [[dumbemail-read-receipts]].) */
  readReceipts: boolean;
  /** Hold an outgoing message briefly so it can be undone (Gmail-style). Off → send immediately. */
  undoSend: boolean;
  /** How long (seconds) the undo-send window lasts. */
  undoSendSeconds: UndoSeconds;
  /** Composer default font / size (px; 0 = inherit) / text color ("" = theme default). */
  composeFont: ComposeFont;
  composeSize: ComposeSize;
  composeColor: string;
  /** Whether the composer opens in advanced mode (more tools, taller editor). */
  composerAdvanced: boolean;
  /** Saved signatures, the chosen one, and when it's appended. */
  signatures: SignatureItem[];
  activeSignatureId: string | null;
  signatureMode: SignatureMode;
}

export const DEFAULT_PREFS: Prefs = {
  lang: "system",
  theme: DEFAULT_THEME,
  chatWallpaper: DEFAULT_WALLPAPER,
  autoSync: true,
  syncIntervalSec: 60,
  syncBurst: true,
  enterToSend: true,
  // ON by default (2026-07-31, user's call): a designed email with its images
  // held back is a broken-looking email, and the bubble now scales the real thing
  // to fit — so the default should show mail as it was actually sent.
  //
  // WHAT IT COSTS, stated plainly: a remote image is fetched from the sender's
  // server, so loading one tells them you opened the message, roughly when, and
  // from which IP. Marketing mail relies on invisible 1×1 "tracking pixels" for
  // exactly this. That is the SAME class of signal as an MDN read receipt (see
  // `readReceipts`) — "the recipient read it" — just taken without asking. The
  // honest long-term home for this decision is one clear place where the user
  // governs every read-signal together; until that exists, this stays an
  // independent toggle in Settings and the hint copy spells out the trade-off.
  loadRemoteImages: true,
  signature: "",
  readReceipts: false,
  undoSend: true,
  undoSendSeconds: 5,
  composeFont: "default",
  composeSize: 0,
  composeColor: "",
  composerAdvanced: false,
  signatures: [],
  activeSignatureId: null,
  signatureMode: "newChat",
};

/**
 * Preferences that belong to the DEVICE, not to the mailbox.
 *
 * THE RULE: does the preference leave this screen? A setting that changes what
 * other people receive, or what the mailbox itself does — a signature, a read
 * receipt, the font an outgoing message is written in — belongs to the account
 * and should follow it to every device. A setting that only changes what YOU
 * see and how the app behaves in your hands belongs to the device.
 *
 * WHY THIS EXISTS. Everything used to live in `accounts.prefs_json`, so the
 * theme was a property of the mailbox. Sign in to a second account on the same
 * phone and the colours changed underneath you — but one person with five
 * mailboxes is still one person, with one pair of eyes and one screen. The same
 * argument covers the language they read in, and the sync cadence, which is
 * really a statement about this device's battery and data plan.
 *
 * WHERE THEY LIVE: the prefs cookie (which the server reads to render the first
 * paint without a flash), mirrored to localStorage because Safari caps the life
 * of a script-set cookie at seven days and a theme that resets weekly is worse
 * than no setting at all. Never the database, in either direction — the server
 * drops these from both the read and the write, so an older tab cannot push a
 * device setting back into the account.
 */
export const DEVICE_PREF_KEYS = [
  "lang",
  "theme",
  "chatWallpaper",
  "autoSync",
  "syncIntervalSec",
  "syncBurst",
  "enterToSend",
  "composerAdvanced",
] as const satisfies readonly (keyof Prefs)[];

export type DevicePrefKey = (typeof DEVICE_PREF_KEYS)[number];

const DEVICE_KEY_SET: ReadonlySet<string> = new Set(DEVICE_PREF_KEYS);

export function isDevicePref(key: string): boolean {
  return DEVICE_KEY_SET.has(key);
}

/** Only the device half — what the cookie and localStorage keep. */
export function deviceScoped(p: Partial<Prefs>): Partial<Prefs> {
  return pickPrefs(p, true);
}

/** Only the account half — what the database keeps and syncs between devices. */
export function accountScoped(p: Partial<Prefs>): Partial<Prefs> {
  return pickPrefs(p, false);
}

function pickPrefs(p: Partial<Prefs>, wantDevice: boolean): Partial<Prefs> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (v !== undefined && isDevicePref(k) === wantDevice) out[k] = v;
  }
  return out as Partial<Prefs>;
}

function isSyncInterval(v: unknown): v is SyncInterval {
  return typeof v === "number" && (SYNC_INTERVALS as readonly number[]).includes(v);
}

function isUndoSeconds(v: unknown): v is UndoSeconds {
  return typeof v === "number" && (UNDO_SECONDS as readonly number[]).includes(v);
}

function isComposeFont(v: unknown): v is ComposeFont {
  return v === "default" || v === "sans" || v === "serif" || v === "mono";
}
function isComposeSize(v: unknown): v is ComposeSize {
  return typeof v === "number" && (COMPOSE_SIZES as readonly number[]).includes(v);
}
function isSignatureMode(v: unknown): v is SignatureMode {
  return v === "off" || v === "newChat" || v === "always";
}
function sanitizeSignatures(raw: unknown[]): SignatureItem[] {
  const out: SignatureItem[] = [];
  for (const item of raw.slice(0, 12)) {
    if (item && typeof item === "object") {
      const r = item as Record<string, unknown>;
      const id = typeof r.id === "string" ? r.id.slice(0, 64) : "";
      const name = typeof r.name === "string" ? r.name.slice(0, 80) : "";
      const body = typeof r.body === "string" ? r.body.slice(0, 2000) : "";
      if (id) out.push({ id, name, body });
    }
  }
  return out;
}

/** The body of the currently selected signature (falls back to the legacy single signature). */
export function activeSignatureBody(p: Prefs): string {
  if (p.signatures.length) {
    const sig = p.signatures.find((s) => s.id === p.activeSignatureId) ?? p.signatures[0];
    return (sig?.body ?? "").trim();
  }
  return (p.signature ?? "").trim();
}

/** The signature text to append given the mode, or "" if none applies. */
export function signatureToAppend(p: Prefs, isNewConversation: boolean): string {
  if (p.signatureMode === "off") return "";
  if (p.signatureMode === "newChat" && !isNewConversation) return "";
  return activeSignatureBody(p);
}

/** Wrap a plain-text body in the user's default font/size/color so a new
 *  conversation looks like their chosen style. Returns null when no style is set
 *  (the caller then sends plain text only). */
export function styledBodyHtml(p: Prefs, text: string): string | null {
  const parts: string[] = [];
  const ff = fontFamilyFor(p.composeFont);
  if (ff) parts.push(`font-family:${ff}`);
  if (p.composeSize) parts.push(`font-size:${p.composeSize}px`);
  if (p.composeColor) parts.push(`color:${p.composeColor}`);
  if (!parts.length) return null;
  const esc = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
  return `<div style="${parts.join(";")}">${esc}</div>`;
}

export function isLocale(v: unknown): v is Locale {
  return v === "en" || v === "he";
}
export function isLangPref(v: unknown): v is LangPref {
  return v === "system" || isLocale(v);
}
export function dirFor(locale: Locale): "rtl" | "ltr" {
  return locale === "he" ? "rtl" : "ltr";
}

/** Resolve a stored pref into a concrete locale using a pre-computed detection. */
export function resolveLocale(pref: LangPref, detected: Locale): Locale {
  return pref === "system" ? detected : pref;
}

function pickLocale(tags: string[]): Locale {
  for (const raw of tags) {
    const tag = (raw || "").toLowerCase().trim();
    if (tag.startsWith("he") || tag.startsWith("iw")) return "he";
    if (tag.startsWith("en")) return "en";
  }
  return DEFAULT_LOCALE;
}

/** Client-only: best-effort locale from the browser's language list. */
export function detectClientLocale(): Locale {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  const langs = navigator.languages?.length ? [...navigator.languages] : [navigator.language];
  return pickLocale(langs);
}

/** Server-only: locale from an Accept-Language header (ignores q-weights, takes order). */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale {
  if (!header) return DEFAULT_LOCALE;
  return pickLocale(header.split(",").map((p) => p.split(";")[0]));
}

export function sanitizePrefs(raw: unknown): Partial<Prefs> {
  const out: Partial<Prefs> = {};
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (isLangPref(r.lang)) out.lang = r.lang;
    if (isThemeKey(r.theme)) out.theme = r.theme;
    if (isWallpaperKey(r.chatWallpaper)) out.chatWallpaper = r.chatWallpaper;
    if (typeof r.autoSync === "boolean") out.autoSync = r.autoSync;
    if (isSyncInterval(r.syncIntervalSec)) out.syncIntervalSec = r.syncIntervalSec;
    if (typeof r.syncBurst === "boolean") out.syncBurst = r.syncBurst;
    if (typeof r.enterToSend === "boolean") out.enterToSend = r.enterToSend;
    if (typeof r.loadRemoteImages === "boolean") out.loadRemoteImages = r.loadRemoteImages;
    // Cap a stored signature so a runaway value can't bloat the cookie/DB row.
    if (typeof r.signature === "string") out.signature = r.signature.slice(0, 2000);
    // One symmetric toggle, default OFF. Only an explicit value overrides the
    // default; the two legacy switches (requestReceipts + sendReceipts) are not read.
    if (typeof r.readReceipts === "boolean") out.readReceipts = r.readReceipts;
    if (typeof r.undoSend === "boolean") out.undoSend = r.undoSend;
    if (isUndoSeconds(r.undoSendSeconds)) out.undoSendSeconds = r.undoSendSeconds;
    if (isComposeFont(r.composeFont)) out.composeFont = r.composeFont;
    if (isComposeSize(r.composeSize)) out.composeSize = r.composeSize;
    if (typeof r.composeColor === "string") {
      // Only a hex color (or empty) — it's interpolated into an outgoing style.
      const c = r.composeColor.slice(0, 32);
      if (c === "" || /^#[0-9a-fA-F]{3,8}$/.test(c)) out.composeColor = c;
    }
    if (typeof r.composerAdvanced === "boolean") out.composerAdvanced = r.composerAdvanced;
    if (Array.isArray(r.signatures)) out.signatures = sanitizeSignatures(r.signatures);
    if (r.activeSignatureId === null || typeof r.activeSignatureId === "string")
      out.activeSignatureId =
        typeof r.activeSignatureId === "string" ? r.activeSignatureId.slice(0, 64) : null;
    if (isSignatureMode(r.signatureMode)) out.signatureMode = r.signatureMode;
  }
  return out;
}

/**
 * The prefs cookie to write when the ACTIVE ACCOUNT changes.
 *
 * Both halves come from where they belong: the look of the app from the cookie
 * this device already had, and the mailbox's own settings from the account being
 * switched to. Writing the cookie at all is what keeps the reload flash-free —
 * the server paints from it before any JavaScript runs.
 *
 * THIS IS WHERE THE PER-ACCOUNT THEME ACTUALLY LIVED. The switch route used to
 * rewrite the whole cookie from the target account's row, so the second mailbox
 * repainted the app in its own colours on the way in. Splitting the preferences
 * on the client fixed nothing by itself: the client pruned the cookie, and then
 * this response's Set-Cookie overwrote it a moment later.
 */
export function prefsForAccountSwitch(
  incomingCookie: Partial<Prefs>,
  storedAccountPrefs: unknown,
): Prefs {
  return {
    ...DEFAULT_PREFS,
    ...deviceScoped(incomingCookie),
    ...accountScoped(sanitizePrefs(storedAccountPrefs)),
  };
}

/** Parse the prefs cookie value (JSON) into a sanitized partial.
 *
 *  Takes the DECODED value — which is what a server framework hands you from a
 *  request's cookie jar. Reading `document.cookie` in a browser gives you the
 *  raw, percent-encoded form instead; use `parseRawPrefsCookie` for that. */
export function parsePrefsCookie(value: string | undefined | null): Partial<Prefs> {
  if (!value) return {};
  try {
    return sanitizePrefs(JSON.parse(value));
  } catch {
    return {};
  }
}

/** The wire form of the cookie: JSON, percent-encoded. */
export function serializePrefsCookie(prefs: Partial<Prefs>): string {
  return encodeURIComponent(JSON.stringify(prefs));
}

/**
 * Parse what `document.cookie` actually contains.
 *
 * The decode is the whole point. Without it `JSON.parse` is handed a string
 * beginning `%7B%22lang%22`, throws, and the caller silently gets "no
 * preferences" — which, for a function whose job is to rewrite the cookie,
 * means quietly erasing it. That is exactly how the theme reset itself on the
 * first account switch after the device/account split; `parsePrefsCookie` looks
 * like the right function to call and is not.
 */
export function parseRawPrefsCookie(raw: string | undefined | null): Partial<Prefs> {
  if (!raw) return {};
  try {
    return parsePrefsCookie(decodeURIComponent(raw));
  } catch {
    return {};
  }
}
