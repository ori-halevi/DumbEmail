// A forward "in flight": the user picked what to forward and where, but hasn't
// composed their note yet. It's stashed here while we navigate INTO the target
// chat — a different ChatScreen instance than the one the forward started from —
// where it surfaces as a chip above the composer (Telegram-style). The target
// chat reads it on mount, the user optionally types a note, and the send routes
// to api.forward. Email-native: it becomes ONE email (note on top + forwarded
// block below), never a fabricated two-message thing.
//
// Backed by sessionStorage so it survives the client-side route change (and an
// accidental reload) but never leaks across sessions.

export interface PendingForward {
  messageIds: string[];
  mode: "inline" | "plain" | "eml";
  // The target chat we navigated into — used to match the landing ChatScreen.
  // For a brand-new conversation ("create & enter") this is the DRAFT sentinel
  // ("new"): there's no real thread yet, so the chip lands in a draft chat and
  // send() creates the conversation from `draftTo`.
  threadId: string;
  contactId: string;
  // A tiny preview for the chip (who/what is being forwarded).
  sourceName: string | null;
  snippet: string | null;
  count: number;
  // Brand-new-conversation target (only when threadId is the draft sentinel):
  // the address(es) to compose to on send, plus a header label for the draft chat.
  draftTo?: { address: string; name: string | null }[];
  draftTitle?: string | null;
}

const KEY = "dumbemail:pending-forward";
// The composer note typed in a draft chat ("create & enter" — a not-yet-created
// conversation). It has no real thread, so it can't live in the OPFS `drafts` table
// (FK to threads); like the pending-forward that created the draft chat, it rides in
// sessionStorage — surviving a route change / reload, never leaking across sessions.
const NOTE_KEY = "dumbemail:draft-note";
// The draft-chat sentinel (mirrors ChatScreen's DRAFT_THREAD_ID). A pending-forward
// with this threadId is a brand-new-conversation "create & enter".
const DRAFT_SENTINEL = "new";

export function setPendingForward(p: PendingForward): void {
  try {
    // Starting a fresh draft compose → drop any note left over from a prior, abandoned
    // draft chat so it can't bleed into this new conversation (different recipients).
    if (p.threadId === DRAFT_SENTINEL) sessionStorage.removeItem(NOTE_KEY);
    sessionStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* private mode / quota — the feature just degrades to no chip */
  }
}

/** Persist (or clear, when blank) the draft chat's composer note. */
export function saveDraftNote(html: string): void {
  try {
    if (html && html.trim()) sessionStorage.setItem(NOTE_KEY, html);
    else sessionStorage.removeItem(NOTE_KEY);
  } catch {
    /* private mode / quota — the note just won't persist */
  }
}

/** Restore the draft chat's composer note (null if none). Non-destructive. */
export function getDraftNote(): string | null {
  try {
    return sessionStorage.getItem(NOTE_KEY);
  } catch {
    return null;
  }
}

/** Drop the draft chat's note — on send (conversation created) or cancel. */
export function clearDraftNote(): void {
  try {
    sessionStorage.removeItem(NOTE_KEY);
  } catch {
    /* ignore */
  }
}

/** Read WITHOUT consuming, iff it targets this thread. Used by a draft chat to
 *  build its synthetic header from the staged forward while the chip-pickup effect
 *  is the one that actually consumes it. */
export function peekPendingForwardFor(threadId: string): PendingForward | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingForward;
    return p.threadId === threadId ? p : null;
  } catch {
    return null;
  }
}

/** Read & CONSUME the pending forward iff it targets this thread. One-shot: it's
 *  cleared as it's taken, so a later remount of the same chat won't re-show it. */
export function takePendingForwardFor(threadId: string): PendingForward | null {
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingForward;
    if (p.threadId !== threadId) return null;
    sessionStorage.removeItem(KEY);
    return p;
  } catch {
    sessionStorage.removeItem(KEY);
    return null;
  }
}

export function clearPendingForward(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
