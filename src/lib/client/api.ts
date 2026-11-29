// Browser-side typed wrappers around the JSON API.
//
// Zero-state is the ONLY mode: every mail read/write happens in the browser's
// OPFS store via the stateless relay (`local-first.ts` / `relayPost`). The only
// calls that still hit a real server route are the ones that legitimately need
// server state — auth/session, the admin approval panel, account preferences,
// and link-preview fetching — none of which touch other people's mail.
import type {
  AccountDTO,
  AccountDataDTO,
  AdminAccountDTO,
  AdminDataInventoryDTO,
  AdminOverviewDTO,
  PreapprovalDTO,
  MyDataDTO,
  FolderMessageBodyDTO,
  FolderMessageDTO,
  LinkPreviewDTO,
  MessageDTO,
  SessionAccountDTO,
} from "../api/dto";
import type {
  ProviderStatus as ProviderHealthStatus,
  ProviderSnapshot as ProviderHealthSnapshot,
  ProviderEvent as ProviderHealthEvent,
} from "../imap/provider-health";
import { reportRequestFailure, reportOnline } from "./connection";
import { relayPost } from "./relay";
import { ApiError } from "./errors";
import { toastError, suppressErrorToasts } from "./toast";

// `ApiError` is the canonical client error type — it now lives in `./errors`
// alongside the rest of the client error handling (classification, retry). It's
// re-exported here so the many `import { api, ApiError } from "@/lib/client/api"`
// call sites keep working unchanged.
export { ApiError } from "./errors";

// Once we've seen a 403 we bounce to /chats exactly once; the guard stops a
// burst of in-flight requests from each kicking off their own navigation.
let redirectingForAuth = false;

/** A maintenance action for the admin dashboard. */
export type AdminMaintenance =
  | { action: "vacuum" }
  | { action: "purgeSuspended" };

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
    // Network-layer failure (offline / weak connection / timeout) — classify it
    // so the UI can fall back to cached data behind a banner that tells the
    // truth: in the app a refused connection means our own in-app server
    // stopped answering, which no amount of checking the Wi-Fi will fix.
    reportRequestFailure(e, url);
    throw e;
  }
  reportOnline(); // got a response → the connection works
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = toApiError(res, data);
    toastError(err); // surface it app-wide (no-op when a caller opted out)
    throw err;
  }
  return data as T;
}

/** Build a typed ApiError from a failed response, and — for a 403 (the account
 *  became pending/suspended mid-session) — bounce to /chats so the server
 *  re-renders the proper "waiting for approval" screen instead of leaving the SPA
 *  stuck on a stale inbox that re-fires 403s forever. */
function toApiError(res: Response, data: unknown): ApiError {
  if (res.status === 403 && typeof window !== "undefined" && !redirectingForAuth) {
    redirectingForAuth = true;
    window.location.assign("/chats");
  }
  // Understands both the structured wire ({ error, code, category, requestId })
  // and the legacy { error } shape — classification falls back to the HTTP status.
  return ApiError.fromResponse(res, data);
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

  login: async (email: string, password: string, imapHost?: string, imapPort?: number) => {
    const r = await req<{ ok: true; account: AccountDTO }>("/api/auth/login", {
      method: "POST",
      // The server verifies the password against IMAP but persists only a
      // placeholder; the browser keeps the real credentials for the relay.
      body: JSON.stringify({ email, password, imapHost, imapPort }),
    });
    try {
      const { storeCreds } = await import("./creds");
      // Key by the account email so a second logged-in mailbox doesn't clobber
      // the first — the relay then picks the set matching the active account.
      storeCreds(r.account?.email ?? email, { password, imapHost, imapPort });
    } catch {
      /* storage unavailable — the relay can't authenticate without these */
    }
    // A successful login makes this mailbox the active one server-side, so point
    // the local reads at it immediately — otherwise the first paint after a SECOND
    // login could read the previously-active account's data until the first sync
    // lands and re-anchors it.
    try {
      const { setActiveAccountEmail } = await import("./active-account");
      setActiveAccountEmail(r.account?.email ?? email);
      // Tell the preference layer the mailbox changed. Signing in is a client
      // navigation, so PrefsProvider is never remounted and would otherwise keep
      // serving the previous account's settings for the rest of the session.
      try {
        window.dispatchEvent(new Event("de:account-changed"));
      } catch {
        /* no window (SSR) — nothing is listening anyway */
      }

    } catch {
      /* storage unavailable — currentAccountId falls back to the sync heuristic */
    }
    return r;
  },

  // Switch the active account (no password — credentials are already stored).
  switchAccount: async (accountId: string) => {
    const r = await req<{ ok: true; account: AccountDTO }>("/api/auth/switch", {
      method: "POST",
      body: JSON.stringify({ accountId }),
    });
    // Re-point local reads at the now-active mailbox BEFORE the caller reloads, so
    // the rebooted app paints the right account from its first query (the switcher
    // does a hard navigation right after this resolves). The post-reload sync also
    // re-anchors it, but setting it here avoids a stale flash of the prior account.
    try {
      const { setActiveAccountEmail } = await import("./active-account");
      setActiveAccountEmail(r.account.email);
      // Tell the preference layer the mailbox changed. Signing in is a client
      // navigation, so PrefsProvider is never remounted and would otherwise keep
      // serving the previous account's settings for the rest of the session.
      try {
        window.dispatchEvent(new Event("de:account-changed"));
      } catch {
        /* no window (SSR) — nothing is listening anyway */
      }

    } catch {
      /* storage unavailable — currentAccountId falls back to the sync heuristic */
    }
    return r;
  },

  // Default logs out only ONE account (others stay): the explicit `targetEmail` the
  // UI named — so the right mailbox always leaves, even if the server's active
  // pointer has drifted (another tab, stale render) — falling back to the active
  // account when omitted. `all` logs out of everything. `active` is the account
  // that's active afterwards, or null.
  logout: async (all = false, targetEmail?: string) => {
    const r = await req<{ ok: true; active: AccountDTO | null; removed?: string | null }>(
      "/api/auth/logout",
      { method: "POST", body: JSON.stringify({ all, email: targetEmail }) },
    );
    try {
      // Only an EXPLICIT full logout (`all`) wipes every stored credential. A
      // single-account logout drops ONLY the mailbox that left — the server-confirmed
      // `removed`, or, as a fallback, the `targetEmail` we asked to remove — so the
      // other still-logged-in accounts keep working through the relay. Critically, a
      // missing target must NOT fall back to clearing everything: that would silently
      // log the browser out of every OTHER account too.
      if (all) {
        const { clearCreds } = await import("./creds");
        clearCreds();
      } else {
        const removed = r.removed ?? targetEmail;
        if (removed) {
          const { removeCreds } = await import("./creds");
          removeCreds(removed);
        }
      }
      // Re-anchor the active mailbox to whichever account remains active (a single-
      // account logout falls back to another logged-in mailbox), or clear it on a
      // full logout so a later login starts clean.
      const { setActiveAccountEmail } = await import("./active-account");
      setActiveAccountEmail(r.active?.email ?? null);
    } catch {
      /* ignore */
    }
    return r;
  },

  // "Right to be forgotten": permanently erase ONE account and all of its
  // server-side state, then log out of it. `targetEmail` names the account the UI
  // showed the user (falls back to the active one). `active` is the account left
  // active afterwards (another logged-in mailbox), or null when the user is fully
  // out; `email` is the address that was wiped.
  forget: async (targetEmail?: string) => {
    const r = await req<{ ok: true; active: AccountDTO | null; email: string | null }>(
      "/api/auth/forget",
      { method: "POST", body: JSON.stringify({ email: targetEmail }) },
    );
    // "Right to be forgotten" must also erase the browser-held credentials of the
    // wiped mailbox — otherwise the password lingers in localStorage.
    try {
      // Erase ONLY the wiped mailbox's browser credentials (server-confirmed
      // `email`, or the `targetEmail` we asked to wipe). We deliberately do NOT
      // clearCreds() when the server reports no remaining `active` account: a
      // single-account "forget" must never wipe the still-logged-in accounts'
      // creds, and `active` can come back null for reasons unrelated to whether the
      // browser still holds them (the session list filtered empty server-side). If
      // this really was the last account, removeCreds() already empties the map.
      const removed = r.email ?? targetEmail;
      const { removeCreds } = await import("./creds");
      if (removed) removeCreds(removed);
      // Same re-anchor as logout: point at the mailbox left active, or clear it
      // when the user is now fully signed out.
      const { setActiveAccountEmail } = await import("./active-account");
      setActiveAccountEmail(r.active?.email ?? null);
    } catch {
      /* ignore */
    }
    return r;
  },

  // "Fresh start": wipe all the account's SERVER data + reset prefs, WITHOUT
  // logging out (the account row, session and stored credentials survive). The
  // browser-side OPFS store + snapshots are cleared by the caller. Deliberately
  // does NOT touch creds or the active-account anchor — staying connected is the
  // whole point.
  wipe: () => req<{ ok: true; account: AccountDTO }>("/api/account/wipe", { method: "POST" }),

  // Flip the onboarding gate — the user pressed "start" on the empty Chats screen.
  // Idempotent (stamps started_at only when still NULL). The caller refreshes the
  // route afterward so the server layout re-renders into the real app and syncs.
  markStarted: () =>
    req<{ ok: true; account: AccountDTO }>("/api/account/started", { method: "POST" }),

  // Bytes the server holds for this account at rest — the "we keep almost nothing"
  // number on the clean start screen.
  accountStorage: () => req<{ bytes: number }>("/api/account/storage"),

  // "Everything the server keeps about me" — the data-transparency view (own
  // account data + this browser's logged-in sessions). Self only.
  accountData: () => req<MyDataDTO>("/api/account/data"),

  // ── User preferences (language, theme) — synced to the account in the DB ──
  getSettings: () =>
    req<{ prefs: Record<string, unknown>; legacyDevice?: Record<string, unknown> }>(
      "/api/settings",
    ),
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

  // Pre-approvals: clear an email to skip the approval gate before they sign up.
  adminPreapprovals: () =>
    req<{ preapprovals: PreapprovalDTO[] }>("/api/admin/preapprovals"),
  adminAddPreapproval: (email: string) =>
    req<{ ok: true; preapprovals: PreapprovalDTO[] }>("/api/admin/preapprovals", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  adminRemovePreapproval: (email: string) =>
    req<{ ok: true; preapprovals: PreapprovalDTO[] }>("/api/admin/preapprovals", {
      method: "DELETE",
      body: JSON.stringify({ email }),
    }),

  adminStats: () => req<{ overview: AdminOverviewDTO }>("/api/admin/stats"),

  // Live outbound-IMAP provider health (circuit-breaker state + recent throttle
  // events) for the admin board. In-memory/per-process on the server (zero-state).
  adminProviderHealth: () =>
    req<{
      status: ProviderHealthStatus;
      providers: ProviderHealthSnapshot[];
      events: ProviderHealthEvent[];
    }>("/api/admin/provider-health"),

  // A physical inventory of the whole server DB (tables/sizes/config) — the admin
  // "everything the server holds" view.
  adminDataInventory: () =>
    req<{ inventory: AdminDataInventoryDTO }>("/api/admin/data"),

  // The full server-side record of one account (admin drill-down). The GET lives
  // on the [id] route itself (no /data subpath), alongside its POST/DELETE.
  adminAccountData: (id: string) =>
    req<{ data: AccountDataDTO }>(`/api/admin/accounts/${id}`),

  adminMaintenance: (input: AdminMaintenance) =>
    req<{ ok: true; removed?: number }>("/api/admin/maintenance", {
      method: "POST",
      body: JSON.stringify(input),
    }),

  // Sync through the stateless relay into OPFS (the server keeps nothing).
  sync: async () => {
    // Background/manual sync — failures are handled inline (silent poll retry / a
    // syncNote), so don't fire a global error toast on top.
    const { syncLocalFirst } = await import("./local-first");
    return (
      (await suppressErrorToasts(() => syncLocalFirst())) ?? {
        ok: true,
        newCount: 0,
        unreadArrivals: 0,
        changes: { new: 0, flags: 0, deletes: 0 },
      }
    );
  },

  syncOlder: async () => {
    const { runClientBackfill } = await import("./sync");
    const r = await runClientBackfill();
    return { ok: true as const, newCount: r.newCount, done: r.done };
  },

  // User-driven "reconnect / reset sync": drop the cursors and force a clean full
  // re-fetch (the escape hatch for a wedged "advanced cursors but empty" store).
  // Caller shows the outcome inline, so don't fire a global toast on top.
  reconnect: async () => {
    const { reconnectSync } = await import("./sync");
    const r = await suppressErrorToasts(() => reconnectSync());
    return { ok: true as const, newCount: r.newCount };
  },

  // Background list loads — a failure shows nothing rather than a toast (they're
  // fired from effects with their own .catch and reload on the next open).
  contacts: async (q?: string) => {
    const { contactsLocalFirst } = await import("./local-first");
    return { contacts: (await suppressErrorToasts(() => contactsLocalFirst(q))) ?? [] };
  },

  groups: async () => {
    const { groupsLocalFirst } = await import("./local-first");
    return { groups: (await suppressErrorToasts(() => groupsLocalFirst())) ?? [] };
  },

  // Open a new conversation (1 recipient → 1:1, 2+ → group). Returns the new
  // thread/contact ids so the caller can navigate straight into the chat.
  compose: async (input: {
    to: { address: string; name: string | null }[];
    cc?: { address: string; name: string | null }[];
    subject: string;
    body: string;
    bodyHtml?: string | null;
    fromAddress?: string;
    files?: File[];
  }): Promise<{ ok: true; threadId: string; contactId: string; message: MessageDTO }> => {
    // Files go up as raw multipart parts (see composeLocalFirst), like api.send —
    // not base64-in-JSON, which inflated them ~33% and bounced the request.
    const { composeLocalFirst } = await import("./local-first");
    const files = input.files ?? [];
    const r = await composeLocalFirst({
      to: input.to,
      cc: input.cc,
      subject: input.subject,
      body: input.body,
      bodyHtml: input.bodyHtml,
      fromAddress: input.fromAddress,
      files,
    });
    if (r) {
      // Cache the uploaded bytes so the file is instantly playable/downloadable in
      // the new chat, before its Sent UID is reconciled (mirrors api.send).
      if (files.length) {
        const { putSentAttachment } = await import("./sent-attachments");
        files.forEach((f, i) => putSentAttachment(r.message.id, i, f));
      }
      return r;
    }
    throw new Error("zero-state: compose failed");
  },

  // Addresses the user can send "as" — for the composer's From picker. Derived
  // from the local OPFS store (own address + any From seen on sent mail).
  identities: async () => {
    const { identitiesLocalFirst } = await import("./local-first");
    return { addresses: (await suppressErrorToasts(() => identitiesLocalFirst())) ?? [] };
  },

  searchMessages: async (q: string) => {
    const { searchLocalFirst } = await import("./local-first");
    return { results: (await searchLocalFirst(q)) ?? [] };
  },

  // Search the whole mailbox on the server (IMAP), importing matches not yet
  // synced. Returns how many were imported and whether more remain.
  searchRemote: async (q: string, max?: number) => {
    const { searchRemoteClient } = await import("./sync");
    const r = await searchRemoteClient(q, max);
    return { ok: true as const, imported: r.imported, more: r.more };
  },

  // The starred (\Flagged) messages collection.
  starred: async () => {
    const { starredLocalFirst } = await import("./local-first");
    return { starred: (await starredLocalFirst()) ?? [] };
  },

  // A live, read-only listing of a raw mail folder (Spam / Trash) from the server.
  // `supported:false` → the account exposes no such folder.
  folder: (kind: "spam" | "trash") =>
    relayPost<{ supported: boolean; messages: FolderMessageDTO[] }>(
      "/api/sync/relay-folder",
      { op: "list", kind },
    ),

  // Act on one folder message by UID: "inbox" (un-junk / restore) or "delete"
  // (Spam → Trash; Trash → permanent). A live IMAP move.
  folderAction: (kind: "spam" | "trash", uid: number, action: "inbox" | "delete") =>
    relayPost<{ ok: true }>("/api/sync/relay-folder", { op: "act", kind, uid, action }),

  // Read one folder message's full (server-sanitized) body, live from the server.
  folderMessage: (kind: "spam" | "trash", uid: number) =>
    relayPost<{ message: FolderMessageBodyDTO | null }>("/api/sync/relay-folder", {
      op: "read",
      kind,
      uid,
    }),

  // Open (creating on first use) the "Saved Messages" chat with yourself — the
  // contact whose address is your own. Returns its contact id to navigate into
  // its topic list.
  savedMessages: async () => {
    const { savedMessagesLocalFirst } = await import("./local-first");
    const r = await savedMessagesLocalFirst();
    if (r) return r;
    throw new Error("zero-state: saved messages unavailable");
  },

  threads: async (contactId: string) => {
    const { threadsLocalFirst } = await import("./local-first");
    const local = await suppressErrorToasts(() => threadsLocalFirst(contactId));
    if (local) return local;
    throw new Error("zero-state: contact not found in local store");
  },

  media: async (contactId: string) => {
    const { contactMediaLocalFirst } = await import("./local-first");
    return { media: (await contactMediaLocalFirst(contactId)) ?? [] };
  },

  // Shared media + links of one thread (the group profile's media/links tabs),
  // scoped to that thread rather than a contact.
  threadMedia: async (threadId: string) => {
    const { threadMediaLocalFirst } = await import("./local-first");
    return (await threadMediaLocalFirst(threadId)) ?? { media: [], links: [] };
  },

  // Groups in common + shared links for the contact profile sheet.
  contactProfile: async (contactId: string) => {
    const { contactProfileLocalFirst } = await import("./local-first");
    return (await contactProfileLocalFirst(contactId)) ?? { groups: [], links: [] };
  },

  linkPreview: (url: string) =>
    req<{ preview: LinkPreviewDTO | null }>(
      `/api/link-preview?url=${encodeURIComponent(url)}`,
    ),

  // Drafts are silent background autosave/restore — never toast on failure.
  getDraft: async (threadId: string) => {
    const { getDraftLocal } = await import("./local-first");
    return suppressErrorToasts(() => getDraftLocal(threadId));
  },
  saveDraft: async (threadId: string, html: string, replyToMessageId: string | null = null) => {
    const { saveDraftLocal } = await import("./local-first");
    await suppressErrorToasts(() => saveDraftLocal(threadId, html, replyToMessageId));
    return { ok: true as const };
  },
  deleteDraft: async (threadId: string) => {
    const { deleteDraftLocal } = await import("./local-first");
    await suppressErrorToasts(() => deleteDraftLocal(threadId));
    return { ok: true as const };
  },
  // The thread's draft SHELF — this conversation's OTHER IMAP drafts (email allows
  // several per thread; the composer holds one). Silent: shelf is a quiet affordance.
  getShelfDrafts: async (threadId: string, force = false) => {
    const { getShelfDraftsLocalFirst } = await import("./local-first");
    return suppressErrorToasts(() => getShelfDraftsLocalFirst(threadId, force));
  },
  // The whole Drafts SPACE — every draft in the real mailbox (reply + new-conversation),
  // for the dedicated "טיוטות" surface. Silent (a quiet affordance).
  getDraftsSpace: async (force = false) => {
    const { getDraftsSpaceLocalFirst } = await import("./local-first");
    return suppressErrorToasts(() => getDraftsSpaceLocalFirst(force));
  },
  // Save a NEW-conversation draft (no thread) to the real mailbox — the "draft that
  // would be the first message". Errors PROPAGATE so the composer keeps the text.
  saveNewDraft: async (input: {
    to: { address: string; name: string | null }[];
    subject: string;
    body: string;
    bodyHtml?: string | null;
    prev?: { mailbox: string; uid: number } | null;
  }) => {
    const { saveNewDraftLocalFirst } = await import("./local-first");
    const at = await suppressErrorToasts(() => saveNewDraftLocalFirst(input));
    // Where it landed, for a caller that will save again over the same draft.
    return { ok: true as const, at };
  },
  // Swap a shelf draft into the composer slot (the current draft is mirrored to
  // IMAP first, so it survives on the shelf). Errors propagate — the caller must
  // know the swap didn't happen; toasts stay suppressed (it shows its own).
  adoptShelfDraft: async (
    threadId: string,
    draft: { uid: number; mailbox: string; html: string; replyToMessageId?: string | null },
    currentReplyToMessageId: string | null = null,
  ) => {
    const { adoptShelfDraftLocalFirst } = await import("./local-first");
    await suppressErrorToasts(() =>
      adoptShelfDraftLocalFirst(threadId, draft, currentReplyToMessageId),
    );
    return { ok: true as const };
  },
  // Discard a shelf draft (a thread's other IMAP draft) from the real mailbox.
  // Errors propagate so the card can stay put + toast; toasts otherwise suppressed.
  discardShelfDraft: async (mailbox: string, uid: number) => {
    const { discardShelfDraftLocalFirst } = await import("./local-first");
    await suppressErrorToasts(() => discardShelfDraftLocalFirst(mailbox, uid));
    return { ok: true as const };
  },
  // Explicit "save as draft" (long-press Send): mirror the composer to the real IMAP
  // Drafts mailbox and clear it. Errors PROPAGATE so the caller keeps the text on a
  // failed mirror; toasts suppressed (the composer shows its own).
  saveAsDraft: async (threadId: string, html: string, replyToMessageId: string | null = null) => {
    const { saveAsDraftLocalFirst } = await import("./local-first");
    await suppressErrorToasts(() => saveAsDraftLocalFirst(threadId, html, replyToMessageId));
    return { ok: true as const };
  },

  // Local state for a 1:1 contact "chat" (the 🟡 layer). Pure-local fields
  // (pin/mute/snooze/alias) hit OPFS directly; fields with an IMAP side
  // (seen/archive) run over the contact's mail through the relay.
  contactState: async (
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
  ): Promise<{ ok: true }> => {
    const lf = await import("./local-first");
    const r = await lf.contactStateLocal(contactId, patch);
    if (patch.seen !== undefined) await lf.contactSeenLocalFirst(contactId, patch.seen);
    if (patch.archived !== undefined) await lf.contactInboxLocalFirst(contactId, !patch.archived);
    if (r) return { ok: true };
    throw new Error("zero-state: contact state update failed");
  },

  // Local state for a conversation/group (the 🟡 layer): the user-chosen alias
  // shown in place of the real subject ("" / null clears it), plus mute (silence
  // notifications), archive (hide from the list), and silent members (auto-Bcc).
  threadState: async (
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
  ): Promise<{ ok: true }> => {
    const lf = await import("./local-first");
    const r = await lf.threadStateLocal(threadId, patch);
    if (patch.seen !== undefined) await lf.threadSeenLocalFirst(threadId, patch.seen);
    if (patch.archived !== undefined) await lf.threadInboxLocalFirst(threadId, !patch.archived);
    if (r) return { ok: true };
    throw new Error("zero-state: thread state update failed");
  },

  unsubscribe: async (contactId: string) => {
    const { unsubscribeLocalFirst } = await import("./local-first");
    const r = await unsubscribeLocalFirst(contactId);
    if (r) return r;
    throw new Error("zero-state: no unsubscribe method for this sender");
  },

  setFlag: async (messageId: string, flagged: boolean) => {
    const { setFlagLocalFirst } = await import("./local-first");
    // Optimistic in the chat (reverts + shows inline on failure) — no global toast.
    const r = await suppressErrorToasts(() => setFlagLocalFirst(messageId, flagged));
    if (r) return r;
    throw new Error("zero-state: flag failed");
  },

  // Reply to a sender's read-receipt request with our own MDN (deliberate, opt-in).
  sendReceipt: async (messageId: string) => {
    const { sendReceiptLocalFirst } = await import("./local-first");
    const r = await sendReceiptLocalFirst(messageId);
    if (r) return r;
    throw new Error("zero-state: send receipt failed");
  },

  // "Delete for me" — removes the message from your own mailbox (Trash), best
  // effort on the server. The other side's copy is untouched.
  deleteMessage: async (messageId: string) => {
    const { deleteMessageLocalFirst } = await import("./local-first");
    // ChatScreen surfaces a delete failure inline — no global toast.
    const r = await suppressErrorToasts(() => deleteMessageLocalFirst(messageId));
    if (r) return r;
    throw new Error("zero-state: delete failed");
  },

  // Delete a whole topic OR group (both are threads) — moves your copies to your
  // Trash and removes it from the app. The other side keeps their copy.
  deleteThread: async (threadId: string) => {
    const { deleteThreadLocalFirst } = await import("./local-first");
    // The callers run this behind their own progress toast and resolve it into the
    // failure themselves — a second, generic error bar would just duplicate it.
    const r = await suppressErrorToasts(() => deleteThreadLocalFirst(threadId));
    if (r) return r;
    throw new Error("zero-state: delete thread failed");
  },

  // Delete a whole contact and every 1:1 topic with them. Groups they only take
  // part in stay; the other side's copies are untouched.
  deleteContact: async (contactId: string) => {
    const { deleteContactLocalFirst } = await import("./local-first");
    // Same as deleteThread: the caller's progress toast owns the failure message.
    const r = await suppressErrorToasts(() => deleteContactLocalFirst(contactId));
    if (r) return r;
    throw new Error("zero-state: delete contact failed");
  },

  // Forward messages to another contact/conversation. mode: "inline" (Fwd with
  // attribution + files), "plain" (content only, no credit), "eml" (.eml attached).
  forward: async (
    messageIds: string[],
    target: {
      to?: { address: string; name: string | null }[];
      contactId?: string;
      threadId?: string;
    },
    mode: "inline" | "plain" | "eml",
    note?: { text: string; html?: string | null },
  ) => {
    const { forwardLocalFirst } = await import("./local-first");
    // Caller surfaces failures inline (the composer error / the forward chip).
    const r = await suppressErrorToasts(() => forwardLocalFirst(messageIds, target, mode, note));
    if (r) return r;
    throw new Error("zero-state: forward failed");
  },

  // The faithful original HTML (fidelity-sanitized) for the "show original" view.
  messageSource: async (messageId: string) => {
    const { messageSourceLocalFirst } = await import("./local-first");
    const r = await messageSourceLocalFirst(messageId);
    if (r) return r;
    throw new Error("zero-state: no HTML source for this message");
  },

  rsvp: async (messageId: string, status: "accepted" | "declined" | "tentative") => {
    const { rsvpLocalFirst } = await import("./local-first");
    // ChatScreen shows an RSVP failure inline — no global toast.
    const r = await suppressErrorToasts(() => rsvpLocalFirst(messageId, status));
    if (r) return r;
    throw new Error("zero-state: RSVP failed");
  },

  // Open the thread via the relay (server-side messageDTO + IMAP body fetch),
  // persisting bodies into OPFS.
  messages: async (
    threadId: string,
    withBodies = false,
    markRead = false,
    // Resolve attachment/inline blobs — only on display calls. warm + the markRead
    // commit pass false (they discard the result; see messagesLocalFirst).
    resolveBlobs = true,
  ) => {
    const { messagesLocalFirst } = await import("./local-first");
    // Open/poll failures are shown inline (the chat's "load failed" + retry), so
    // don't also fire a global toast. `notices` on the DISPLAY path (resolveBlobs)
    // keeps the "still working, just slow" note alive: this is the one call the
    // user sits and watches ("טוען הודעות…"), and a silent 90s relay stall on it
    // is indistinguishable from the app having frozen. Warm/commit calls (which
    // nobody is watching) stay fully silent.
    const local = await suppressErrorToasts(
      () => messagesLocalFirst(threadId, withBodies, markRead, resolveBlobs),
      { notices: resolveBlobs },
    );
    if (local) return local;
    throw new Error("zero-state: thread not found in local store");
  },

  // Instant, RELAY-FREE first paint for a thread with no snapshot yet: plain-text
  // bubbles straight from OPFS, so a first-ever open isn't a multi-second blank.
  // Returns null when there's nothing local to show. The caller follows up with
  // `messages()` to refine into the server-serialized rich bodies.
  messagesLocal: async (threadId: string) => {
    const { messagesLocalPlainFirst } = await import("./local-first");
    return suppressErrorToasts(() => messagesLocalPlainFirst(threadId));
  },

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
    // Send via the relay (SMTP + append-to-Sent in RAM) and mirror the sent message
    // into OPFS. Files go up as raw multipart parts (see sendLocalFirst) — NOT
    // base64-in-JSON, which inflated them ~33% and bounced as a 400 past ~11MB.
    const { sendLocalFirst } = await import("./local-first");
    const files = input.files ?? [];
    // The composer surfaces a send failure on the message bubble (with retry), so
    // suppress the global toast for this path.
    const r = await suppressErrorToasts(() => sendLocalFirst({
      threadId: input.threadId,
      contactId: input.contactId,
      body: input.body,
      bodyHtml: input.bodyHtml ?? null,
      replyToMessageId: input.replyToMessageId,
      replyAll: input.replyAll,
      toOverride: input.toOverride,
      includeHistory: input.includeHistory,
      fromAddress: input.fromAddress,
      files,
    }));
    if (r) {
      // Keep the just-uploaded bytes locally so the file is instantly playable /
      // downloadable, before its Sent-folder UID is reconciled on the next open.
      if (files.length) {
        const { putSentAttachment } = await import("./sent-attachments");
        files.forEach((f, i) => putSentAttachment(r.message.id, i, f));
      }
      return r;
    }
    throw new Error("zero-state: send failed");
  },
};
