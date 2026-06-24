// Browser-side typed wrappers around the JSON API.
import type {
  AccountDTO,
  AdminAccountDTO,
  AdminOverviewDTO,
  ContactDTO,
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

/** A maintenance action for the admin dashboard. */
export type AdminMaintenance =
  | { action: "vacuum" }
  | { action: "purgeSuspended" }
  | { action: "clearCache"; accountId: string };

export type AdminStatus = "active" | "pending" | "suspended";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
  } catch (e) {
    // Network-layer failure (offline / weak connection) — flag it so the UI can
    // fall back to cached data with an offline banner instead of a hard error.
    reportOffline();
    throw e;
  }
  reportOnline(); // got a response → the connection works
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `שגיאה (${res.status})`);
  }
  return data as T;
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

  sync: () => req<{ ok: true; newCount: number }>("/api/sync", { method: "POST" }),

  syncOlder: () =>
    req<{ ok: true; newCount: number; done: boolean }>("/api/sync/older", {
      method: "POST",
    }),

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
    req<{ ok: true; imported: number; more: boolean }>("/api/search/remote", {
      method: "POST",
      body: JSON.stringify({ q, max }),
    }),

  saved: () => req<{ saved: SearchResultDTO[] }>("/api/saved"),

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
    patch: { customName?: string | null; muted?: boolean; archived?: boolean },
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
    }>(`/api/threads/${threadId}/messages${withBodies ? "?bodies=1" : ""}`),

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
        res = await fetch("/api/send", { method: "POST", body: form });
      } catch (e) {
        reportOffline();
        throw e;
      }
      reportOnline();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((data as { error?: string }).error ?? `שגיאה (${res.status})`);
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
