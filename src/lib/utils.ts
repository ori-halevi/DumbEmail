import { splitQuotedText } from "./mail/quote";

// ── Email helpers ─────────────────────────────────────────────────────────

/** Lowercased, trimmed address used as the stable contact key. */
export function normalizeEmail(addr: string | null | undefined): string {
  return (addr ?? "").trim().toLowerCase();
}

// Common providers offered as completions once the user types "name@…". Not
// only Gmail — the partial after "@" filters the list (empty → show all).
const COMMON_EMAIL_DOMAINS = [
  "gmail.com",
  "outlook.com",
  "hotmail.com",
  "yahoo.com",
  "icloud.com",
  "proton.me",
  "walla.co.il",
];

/**
 * Domain auto-complete for an email being typed: given "john@" or "john@gm",
 * suggest "john@gmail.com" etc. Returns [] unless the input is a single, sane
 * local-part followed by exactly one "@" and a (possibly empty) partial domain.
 */
export function emailDomainSuggestions(query: string, limit = 5): string[] {
  const s = (query ?? "").trim();
  const at = s.indexOf("@");
  if (at <= 0) return []; // need a non-empty local part and an "@"
  if (s.indexOf("@", at + 1) !== -1) return []; // more than one "@"
  const local = s.slice(0, at);
  const partial = s.slice(at + 1).toLowerCase();
  if (/\s/.test(s)) return []; // addresses don't contain whitespace
  return COMMON_EMAIL_DOMAINS.filter((d) => d.startsWith(partial))
    .slice(0, limit)
    .map((d) => `${local.toLowerCase()}@${d}`);
}

/**
 * Normalize a subject for subject-fallback threading: strip Re:/Fwd:/etc.
 * prefixes (Hebrew "תגובה"/"העברה" too) and collapse whitespace.
 */
export function normalizeSubject(subject: string | null | undefined): string {
  let s = (subject ?? "").trim();
  // Full prefix words only — the bare "הע" was over-broad and truncated ordinary
  // subjects ("הערב:", "העולם:"), wrongly merging unrelated subject-keyed threads.
  const prefix = /^\s*(re|fw|fwd|aw|sv|תגובה|העברה)\s*(\[\d+\])?\s*:\s*/i;
  while (prefix.test(s)) s = s.replace(prefix, "");
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** A short preview line from text/plain (or stripped html). */
/**
 * A file size, written so bidi cannot turn it inside out.
 *
 * "752 B" is an LTR run, and dropped into a Hebrew line the bidi algorithm
 * reorders it to "B 752" — which is what the attachment chip showed. The
 * isolate characters (LRI ⁦ … PDI ⁩) fence the run off: it keeps its
 * own direction and takes its place in the surrounding line as a single
 * neutral unit, in Hebrew and in English alike. They are invisible, and they
 * travel with the string — so this holds inside a sentence too, where a `dir`
 * attribute on a wrapper could not reach.
 */
export function formatBytes(bytes: number): string {
  if (!bytes) return "";
  const n =
    bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${Math.round(bytes / 1024)} KB`
        : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `⁦${n}⁩`;
}

export function makeSnippet(text: string | null | undefined, max = 140): string {
  if (!text) return "";
  // Trim the quoted reply/forward/signature so the preview shows new content.
  const clean = splitQuotedText(text)
    .visible.replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
}

/**
 * The same preview, for a message that may be nothing but its files.
 *
 * A photo sent with no caption has no text to show, and a blank line in the chat
 * list says less than nothing — so name the file, the way every messenger does.
 * (Until this existed the client INVENTED a body out of the filenames, to get past
 * a guard that is now gone, and that invention travelled inside the real mail.)
 *
 * Deliberately language-free: this string is STORED on the message row and read in
 * both locales, so it cannot carry a translated word. The count is wrapped in bidi
 * isolates — a Hebrew filename followed by a bare "+2" is reordered into nonsense
 * (law 5).
 */
export function makeSnippetFor(
  text: string | null | undefined,
  attachments: { filename?: string | null; inline?: boolean }[] | null | undefined,
  max = 140,
): string {
  const fromText = makeSnippet(text, max);
  if (fromText) return fromText;
  // Inline parts are the body's own images, not files the person attached.
  const files = (attachments ?? []).filter((a) => !a.inline);
  if (!files.length) return "";
  const name = (files[0]?.filename ?? "").trim();
  const head = name || String(files.length);
  const rest = files.length - 1;
  return rest > 0 ? `📎 ${head} \u2066+${rest}\u2069` : `📎 ${head}`;
}

/**
 * Whether a contact matches a (already-lowercased) search needle. Matches the
 * user's custom alias, the real/derived display name, AND the address — so a
 * renamed contact is findable by either name, and the original is never lost to
 * search. Empty needle matches everything. Used by every contact picker/search
 * so the alias is integrated consistently across the app.
 */
export function contactMatchesQuery(
  c: { name: string; customName?: string | null; email: string },
  needle: string,
): boolean {
  if (!needle) return true;
  return (
    c.name.toLowerCase().includes(needle) ||
    (c.customName ?? "").toLowerCase().includes(needle) ||
    c.email.toLowerCase().includes(needle)
  );
}

/** Whether a group/conversation matches a needle — by its alias or real subject. */
export function groupMatchesQuery(
  g: { subject: string | null; customName?: string | null },
  needle: string,
): boolean {
  if (!needle) return true;
  return (
    (g.subject ?? "").toLowerCase().includes(needle) ||
    (g.customName ?? "").toLowerCase().includes(needle)
  );
}

/** Best display name for a contact: prefer a real name, fall back to local part. */
export function displayNameFor(name: string | null | undefined, email: string): string {
  const n = (name ?? "").trim();
  if (n && n.toLowerCase() !== email.toLowerCase()) return n;
  const local = email.split("@")[0] ?? email;
  return local
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/** Deterministic avatar color from an email, so it's stable across renders. */
const AVATAR_COLORS = [
  "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4",
  "#008080", "#9a6324", "#800000", "#808000", "#000075",
  "#ca8a04", "#0ea5e9", "#db2777", "#16a34a", "#7c3aed",
];
export function avatarColor(email: string): string {
  let h = 0;
  for (let i = 0; i < email.length; i++) h = (h * 31 + email.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}

/**
 * A deterministic, good-looking gradient for the generated-avatar fallback —
 * nicer than a flat color behind the monogram, and stable per seed (email/name).
 */
export function avatarGradient(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  const hue = Math.abs(h) % 360;
  const hue2 = (hue + 38) % 360;
  return `linear-gradient(135deg, hsl(${hue} 62% 55%), hsl(${hue2} 68% 44%))`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}
