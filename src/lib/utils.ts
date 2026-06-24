import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { splitQuotedText } from "./mail/quote";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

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
  const prefix = /^\s*(re|fw|fwd|aw|sv|תגובה|העברה|הע)\s*(\[\d+\])?\s*:\s*/i;
  while (prefix.test(s)) s = s.replace(prefix, "");
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** A short preview line from text/plain (or stripped html). */
export function makeSnippet(text: string | null | undefined, max = 140): string {
  if (!text) return "";
  // Trim the quoted reply/forward/signature so the preview shows new content.
  const clean = splitQuotedText(text)
    .visible.replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > max ? clean.slice(0, max - 1) + "…" : clean;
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
