// Browser-side typed wrappers around the JSON API.
import type {
  AccountDTO,
  AdminAccountDTO,
  AdminOverviewDTO,
  ContactDTO,
  FolderMessageBodyDTO,
  FolderMessageDTO,
  GroupThreadDTO,
  LinkPreviewDTO,
  MediaItemDTO,
  MessageDTO,
  SearchResultDTO,
  SessionAccountDTO,
  SharedLinkDTO,
  ThreadDTO,
} from "../api/dto";
import { reportOffline, reportOnline } from "./connection";

/**
 * A failed HTTP response, carrying the status (and Retry-After when present) so
 * callers can react: 403 → the account is no longer usable, 429 → backed off.
 * Extends Error, so existing `catch (e) { e.message }` paths keep working.
 */
export class ApiError extends Error {
  status: number;
  retryAfterSec?: number;
  constructor(message: string, status: number, retryAfterSec?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

// Once we've seen a 403 we bounce to /chats exactly once; the guard stops a
// burst of in-flight requests from each kicking off their own navigation.
let redirectingForAuth = false;

/** A maintenance action for the admin dashboard. */
export type AdminMaintenance =
  | { action: "vacuum" }
  | { action: "purgeSuspended" }
  | { action: "clearCache"; accountId: string };

export type AdminStatus = "active" | "pending" | "suspended";

// A connection that's open but stalled never rejects on its own, so every
// spinner would hang forever. Abort each request after a ceiling so the UI can
// fall back to cached data + an offline banner. Default suits quick JSON calls;
// slow IMAP/SMTP paths (sync, send, remote search) pass a longer budget.
const DEFAULT_TIMEOUT_MS = 30_000;

/** A timeout abort surfaces like a network failure, so callers fall back to
 *  cached data and the offline banner instead of hanging. */
function withTimeout(init: RequestInit | undefined, timeoutMs: number): RequestInit {
  // Respect a caller-provided signal; otherwise arm a timeout when one is set.
  if (init?.signal || timeoutMs <= 0) return init ?? {};
  return { ...init, signal: AbortSignal.timeout(timeoutMs) };
}

async function req<T>(
  url: string,
  init?: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...withTimeout(init, timeoutMs),
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch (e) {
    // Network-layer failure (offline / weak connection / timeout) — flag it so
    // the UI can fall back to cached data with an offline banner instead of a
    // hard error.
    reportOffline();
    throw e;
  }
  reportOnline(); // got a response → the connection works
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw toApiError(res, data);
  }
  return data as T;
}

/** Build a typed ApiError from a failed response, and — for a 403 (the account
 *  became pending/suspended mid-session) — bounce to /chats so the server
 *  re-renders the proper "waiting for approval" screen instead of leaving the SPA
 *  stuck on a stale inbox that re-fires 403s forever. */
function toApiError(res: Response, data: unknown): ApiError {
  const msg = (data as { error?: string }).error ?? `שגיאה (${res.status})`;
  const raHeader = Number(res.headers.get("retry-after") ?? "");
  const retryAfterSec = Number.isFinite(raHeader) && raHeader > 0 ? raHeader : undefined;
  if (res.status === 403 && typeof window !== "undefined" && !redirectingForAuth) {
    redirectingForAuth = true;
    window.location.assign("/chats");
  }
  return new ApiError(msg, res.status, retryAfterSec);
}

export const api = {
  me: () =>
    req<{
      account: AccountDTO | null;
      isAdmin?: boolean;
      accounts?: SessionAccountDTO[];
      activeId?: string;
    }>("/api/me"),

  // Edit own profile (display name). Returns the refreshed account.
  updateProfile: (patch: { displayName?: string }) =>
    req<{ ok: true; account: AccountDTO; isAdmin: boolean }>("/api/me", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  login: (email: string, password: string, imapHost?: string, imapPort?: number) =>
    req<{ ok: true; account: AccountDTO }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, imapHost, imapPort }),
    }),

  // Switch the active account (no password — credentials are already stored).
  switchAccount: (accountId: string) =>
    req<{ ok: true; account: AccountDTO }>("/api/auth/switch", {
      method: "POST",
      body: JSON.stringify({ accountId }),
    }),

  // Default logs out only the active account (others stay); `all` logs out of
  // everything. `active` is the account that's active afterwards, or null.
  logout: (all = false) =>
    req<{ ok: true; active: AccountDTO | null }>("/api/auth/logout", {
      method: "POST",
      body: JSON.stringify({ all }),
    }),

  // "Right to be forgotten": permanently erase the active account and all of its
  // cached data from the server, then log out. `active` is the account left
  // active afterwards (another logged-in mailbox), or null when the user is fully
  // out; `email` is the address that was wiped.
  forget: () =>
    req<{ ok: true; active: AccountDTO | null; email: string | null }>(
      "/api/auth/forget",
      { method: "POST" },
    ),

  // ── User preferences (language, theme) — synced to the account in the DB ──
  getSettings: () => req<{ prefs: Record<string, unknown> }>("/api/settings"),
  putSettings: (prefs: Record<string, unknown>) =>
    req<{ ok: true; prefs: Record<string, unknown> }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(prefs),
    }),

  // ── Admin (approval panel) ──────────────────────────────────────────────
  adminAccounts: () =>
    req<{ accounts: AdminAccountDTO[] }>("/api/admin/accounts"),

  adminSetStatus: (id: string, status: AdminStatus) =>
    req<{ ok: true; account: AdminAccountDTO | null }>(`/api/admin/accounts/${id}`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),

  adminDeleteAccount: (id: string) =>
    req<{ ok: true }>(`/api/admin/accounts/${id}`, { method: "DELETE" }),

  adminStats: () => req<{ overview: AdminOverviewDTO }>("/api/admin/stats"),

  adminMaintenance: (input: AdminMaintenance) =>
    req<{ ok: true; removed?: number }>("/api/admin/maintenance", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  sync: () =>
    req<{ ok: true; newCount: number }>("/api/sync", { method: "POST" }, 90_000),

  syncOlder: () =>
    req<{ ok: true; newCount: number; done: boolean }>(
      "/api/sync/older",
      { method: "POST" },
      90_000,
    ),

  contacts: (q?: string) =>
    req<{ contacts: ContactDTO[] }>(
      `/api/contacts${q ? `?q=${encodeURIComponent(q)}` : ""}`,
    ),

  groups: () => req<{ groups: GroupThreadDTO[] }>("/api/groups"),

  // Open a new conversation (1 recipient → 1:1, 2+ → group). Returns the new
  // thread/contact ids so the caller can navigate straight into the chat.
  compose: (input: {
    to: { address: string; name: string | null }[];
    cc?: { address: string; name: string | null }[];
    subject: string;
    body: string;
    bodyHtml?: string | null;
    fromAddress?: string;
  }) =>
    req<{ ok: true; threadId: string; contactId: string; message: MessageDTO }>(
      "/api/compose",
      { method: "POST", body: JSON.stringify(input) },
    ),

  identities: () => req<{ addresses: string[] }>("/api/identities"),

  searchMessages: (q: string) =>
    req<{ results: SearchResultDTO[] }>(`/api/search?q=${encodeURIComponent(q)}`),

  // Search the whole mailbox on the server (IMAP), importing matches not yet
  // synced. Returns how many were imported and whether more remain.
  searchRemote: (q: string, max?: number) =>
    req<{ ok: true; imported: number; more: boolean }>(
      "/api/search/remote",
      { method: "POST", body: JSON.stringify({ q, max }) },
      90_000,
    ),

  // The starred (\Flagged) messages collection.
  starred: () => req<{ starred: SearchResultDTO[] }>("/api/starred"),

  // A live, read-only listing of a raw mail folder (Spam / Trash) from the server.
  // `supported:false` → the account exposes no such folder. Allows the longer
  // IMAP budget since it opens a fresh connection.
  folder: (kind: "spam" | "trash") =>
    req<{ supported: boolean; messages: FolderMessageDTO[] }>(
      `/api/folders/${kind}`,
      undefined,
      60_000,
    ),

  // Act on one folder message by UID: "inbox" (un-junk / restore) or "delete"
  // (Spam → Trash; Trash → permanent). A live IMAP move, so the longer budget.
  folderAction: (kind: "spam" | "trash", uid: number, action: "inbox" | "delete") =>
    req<{ ok: true }>(
      `/api/folders/${kind}`,
      { method: "POST", body: JSON.stringify({ uid, action }) },
      60_000,
    ),

  // Read one folder message's full (server-sanitized) body, live from the server.
  folderMessage: (kind: "spam" | "trash", uid: number) =>
    req<{ message: FolderMessageBodyDTO | null }>(
      `/api/folders/${kind}/${uid}`,
      undefined,
      60_000,
    ),

  // Open (creating on first use) the "Saved Messages" chat with yourself — the
  // contact whose address is your own. Returns its contact id to navigate into
  // its topic list.
  savedMessages: () =>
    req<{ contactId: string }>("/api/saved-messages", { method: "POST" }),

  threads: (contactId: string) =>
    req<{ contact: ContactDTO; threads: ThreadDTO[] }>(
      `/api/contacts/${contactId}/threads`,
    ),

  media: (contactId: string) =>
    req<{ media: MediaItemDTO[] }>(`/api/contacts/${contactId}/media`),

  // Shared media + links of one thread (the group profile's media/links tabs),
  // scoped to that thread rather than a contact.
  threadMedia: (threadId: string) =>
    req<{ media: MediaItemDTO[]; links: SharedLinkDTO[] }>(
      `/api/threads/${threadId}/media`,
    ),

  // Groups in common + shared links for the contact profile sheet.
  contactProfile: (contactId: string) =>
    req<{ groups: GroupThreadDTO[]; links: SharedLinkDTO[] }>(
      `/api/contacts/${contactId}/profile`,
    ),

  linkPreview: (url: string) =>
    req<{ preview: LinkPreviewDTO | null }>(
      `/api/link-preview?url=${encodeURIComponent(url)}`,
    ),

  getDraft: (threadId: string) =>
    req<{ html: string | null }>(`/api/threads/${threadId}/draft`),
  saveDraft: (threadId: string, html: string) =>
    req<{ ok: true }>(`/api/threads/${threadId}/draft`, {
      method: "PUT",
      body: JSON.stringify({ html }),
    }),
  deleteDraft: (threadId: string) =>
    req<{ ok: true }>(`/api/threads/${threadId}/draft`, { method: "DELETE" }),

  contactState: (
    contactId: string,
    patch: {
      pinned?: boolean;
      muted?: boolean;
      archived?: boolean;
      // Mark the whole 1:1 chat read (true) / unread (false) — mirrors \Seen.
      seen?: boolean;
      snoozedUntil?: number | null;
      // A user-chosen alias; "" or null clears it (back to the real name).
      customName?: string | null;
    },
  ) =>
    req<{ ok: true }>(`/api/contacts/${contactId}/state`, {
      method: "POST",
      body: JSON.stringify(patch),
    }),

  // Local state for a conversation/group (the 🟡 layer): the user-chosen alias
  // shown in place of the real subject ("" / null clears it), plus mute (silence
  // notifications) and archive (hide from the list) — all local, nothing sent.
  threadState: (
    threadId: string,
    patch: {
      customName?: string | null;
      muted?: boolean;
      archived?: boolean;
      // Mark the topic/group read (true) / unread (false) — mirrors \Seen.
      seen?: boolean;
      // Replace the thread's silent members (auto-Bcc'd on every send). [] clears.
      silentBcc?: { address: string; name: string | null }[] | null;
    },
  ) =>
    req<{ ok: true }>(`/api/threads/${threadId}/state`, {
      method: "POST",
      body: JSON.stringify(patch),
    }),

  unsubscribe: (contactId: string) =>
    req<{ ok: true; method: "mailto" | "http"; url?: string }>(
      `/api/contacts/${contactId}/unsubscribe`,
      { method: "POST" },
    ),

  setFlag: (messageId: string, flagged: boolean) =>
    req<{ ok: true; message: MessageDTO }>(`/api/messages/${messageId}/flag`, {
      method: "POST",
      body: JSON.stringify({ flagged }),
    }),

  // "Delete for me" — removes the message from your own mailbox (Trash), best
  // effort on the server. The other side's copy is untouched.
  deleteMessage: (messageId: string) =>
    req<{ ok: true }>(`/api/messages/${messageId}`, { method: "DELETE" }),

  // Delete a whole topic OR group (both are threads) — moves your copies to your
  // Trash and removes it from the app. The other side keeps their copy.
  deleteThread: (threadId: string) =>
    req<{ ok: true }>(`/api/threads/${threadId}`, { method: "DELETE" }),

  // Delete a whole contact and every 1:1 topic with them. Groups they only take
  // part in stay; the other side's copies are untouched.
  deleteContact: (contactId: string) =>
    req<{ ok: true }>(`/api/contacts/${contactId}`, { method: "DELETE" }),

  // Forward messages to another contact/conversation. mode: "inline" (Fwd with
  // attribution + files), "plain" (content only, no credit), "eml" (.eml attached).
  forward: (
    messageIds: string[],
    target: {
      to?: { address: string; name: string | null }[];
      contactId?: string;
      threadId?: string;
    },
    mode: "inline" | "plain" | "eml",
  ) =>
    req<{ ok: true; threadId: string; contactId: string }>("/api/forward", {
      method: "POST",
      body: JSON.stringify({ messageIds, mode, ...target }),
    }),

  // The faithful original HTML (fidelity-sanitized) for the "show original" view.
  messageSource: (messageId: string) =>
    req<{ html: string }>(`/api/messages/${messageId}/source`),

  rsvp: (messageId: string, status: "accepted" | "declined" | "tentative") =>
    req<{ ok: true; status: string }>(`/api/messages/${messageId}/rsvp`, {
      method: "POST",
      body: JSON.stringify({ status }),
    }),

  messages: (threadId: string, withBodies = false) =>
    req<{
      thread: ThreadDTO;
      contact: ContactDTO | null;
      messages: MessageDTO[];
      bodiesError?: boolean;
    }>(
      `/api/threads/${threadId}/messages${withBodies ? "?bodies=1" : ""}`,
      undefined,
      // Fetching bodies hits IMAP and can be slow on a cold mailbox.
      withBodies ? 60_000 : DEFAULT_TIMEOUT_MS,
    ),

  send: async (input: {
    threadId: string;
    contactId: string;
    body: string;
    bodyHtml?: string | null;
    replyToMessageId: string | null;
    replyAll?: boolean;
    toOverride?: { address: string; name: string | null }[];
    includeHistory?: boolean;
    fromAddress?: string;
    files?: File[];
  }): Promise<{ ok: true; message: MessageDTO }> => {
    // With attachments we must use multipart/form-data (and let the browser set
    // the boundary); without, plain JSON keeps the common path simple.
    if (input.files && input.files.length) {
      const form = new FormData();
      form.set("threadId", input.threadId);
      form.set("contactId", input.contactId);
      form.set("body", input.body);
      if (input.bodyHtml) form.set("bodyHtml", input.bodyHtml);
      if (input.replyToMessageId) form.set("replyToMessageId", input.replyToMessageId);
      form.set("replyAll", String(input.replyAll ?? true));
      if (input.toOverride) form.set("toOverride", JSON.stringify(input.toOverride));
      form.set("includeHistory", String(input.includeHistory ?? false));
      if (input.fromAddress) form.set("fromAddress", input.fromAddress);
      for (const f of input.files) form.append("files", f);
      let res: Response;
      try {
        // Generous ceiling — uploading attachments over mobile data is slow,
        // but a truly stalled upload must still eventually reject.
        res = await fetch("/api/send", {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(120_000),
        });
      } catch (e) {
        reportOffline();
        throw e;
      }
      reportOnline();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw toApiError(res, data);
      }
      return data as { ok: true; message: MessageDTO };
    }
    return req<{ ok: true; message: MessageDTO }>("/api/send", {
      method: "POST",
      body: JSON.stringify({
        threadId: input.threadId,
        contactId: input.contactId,
        body: input.body,
        bodyHtml: input.bodyHtml ?? null,
        replyToMessageId: input.replyToMessageId,
        replyAll: input.replyAll ?? true,
        toOverride: input.toOverride,
        includeHistory: input.includeHistory,
        fromAddress: input.fromAddress,
      }),
    });
  },
};
