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
  ThreadDTO,
} from "../api/dto";

/** A maintenance action for the admin dashboard. */
export type AdminMaintenance =
  | { action: "vacuum" }
  | { action: "purgeSuspended" }
  | { action: "clearCache"; accountId: string };

export type AdminStatus = "active" | "pending" | "suspended";

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `שגיאה (${res.status})`);
  }
  return data as T;
}

export const api = {
  me: () => req<{ account: AccountDTO | null; isAdmin?: boolean }>("/api/me"),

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

  logout: () => req<{ ok: true }>("/api/auth/logout", { method: "POST" }),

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

  saved: () => req<{ saved: SearchResultDTO[] }>("/api/saved"),

  threads: (contactId: string) =>
    req<{ contact: ContactDTO; threads: ThreadDTO[] }>(
      `/api/contacts/${contactId}/threads`,
    ),

  media: (contactId: string) =>
    req<{ media: MediaItemDTO[] }>(`/api/contacts/${contactId}/media`),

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
    },
  ) =>
    req<{ ok: true }>(`/api/contacts/${contactId}/state`, {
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
      const res = await fetch("/api/send", { method: "POST", body: form });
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
