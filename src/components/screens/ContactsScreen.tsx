"use client";

import { useCallbackRef } from "@/components/util/useCallbackRef";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RefreshCw, Search, Loader2, Mail, History, AlertCircle, MessageSquare, Megaphone, Bot, MoreVertical, Pin, BellOff, Archive, ArchiveRestore, Clock, X, MailX, Bookmark, Users, Pencil, UserPlus, Send } from "lucide-react";
import { api } from "@/lib/client/api";
import type { ContactDTO, GroupThreadDTO, SearchResultDTO } from "@/lib/api/dto";
import { Avatar } from "@/components/Avatar";
import { Header } from "@/components/Header";
import { LanguageButton } from "@/components/LanguageButton";
import { ProfileSheet } from "@/components/ProfileSheet";
import { ContactTooltip } from "@/components/ContactTooltip";
import { useOnEscape } from "@/components/util/useOnEscape";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import type { TFunction } from "@/lib/i18n";
import { formatListStamp } from "@/lib/client/format";
import { avatarColor, displayNameFor } from "@/lib/utils";

// The inbox split into messenger-style buckets. People/channels/bots are
// contacts; groups (2+ participants) get their own tab, listed by topic. Labels
// are i18n keys, resolved at render so the tabs follow the active language.
const TABS = [
  { key: "all", labelKey: "chats.tab.all" },
  { key: "person", labelKey: "chats.tab.person" },
  { key: "group", labelKey: "chats.tab.group" },
  { key: "channel", labelKey: "chats.tab.channel" },
  { key: "bot", labelKey: "chats.tab.bot" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

export function ContactsScreen({
  accountEmail,
  displayName,
  isAdmin,
  lastSyncAt,
}: {
  accountEmail: string;
  displayName: string | null;
  isAdmin: boolean;
  lastSyncAt: number | null;
}) {
  const router = useRouter();
  const { prefs, t } = usePrefs();
  const [contacts, setContacts] = useState<ContactDTO[]>([]);
  const [groups, setGroups] = useState<GroupThreadDTO[]>([]);
  const [search, setSearch] = useState("");
  const [tab, setTab] = useState<TabKey>("all");

  // Switching tab also records it, so returning to this screen (e.g. Back from a
  // group chat) restores the same bucket — React state alone is lost on remount.
  function selectTab(key: TabKey) {
    setTab(key);
    try {
      sessionStorage.setItem("chats:tab", key);
    } catch {
      /* storage unavailable (private mode) — tab just won't persist */
    }
  }
  const [menuContact, setMenuContact] = useState<ContactDTO | null>(null);
  const [showSaved, setShowSaved] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  // New-conversation flow: a FAB → a tiny menu → the compose overlay. "direct"
  // opens a 1:1 (with a new or existing contact); "group" starts a group chat.
  const [compose, setCompose] = useState<null | "menu" | "direct" | "group">(null);
  const [msgResults, setMsgResults] = useState<SearchResultDTO[]>([]);
  const [searchingMsgs, setSearchingMsgs] = useState(false);
  const [booting, setBooting] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusError, setStatusError] = useState(false);

  const reload = useCallbackRef(async () => {
    const [{ contacts }, { groups }] = await Promise.all([api.contacts(), api.groups()]);
    setContacts(contacts);
    setGroups(groups);
  });

  const runSync = useCallbackRef(async (label: string) => {
    setSyncing(true);
    setStatusError(false);
    setStatus(label);
    try {
      const { newCount } = await api.sync();
      await reload();
      setStatus(newCount > 0 ? t("chats.added", { count: newCount }) : t("chats.allUpToDate"));
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.syncFailed"));
    } finally {
      setSyncing(false);
    }
  });

  // Background polling: quietly pull new mail while the list is open and visible.
  const pollingRef = useCallbackRef(async () => {
    if (syncing || loadingOlder || document.visibilityState !== "visible") return;
    try {
      const { newCount } = await api.sync();
      await reload();
      if (newCount > 0) {
        setStatusError(false);
        setStatus(t("chats.added", { count: newCount }));
      }
    } catch {
      /* transient — next tick retries */
    }
  });

  // Auto-sync cadence follows the user's preference; turning it off stops the
  // background poll entirely (manual refresh still works).
  useEffect(() => {
    if (!prefs.autoSync) return;
    const handle = setInterval(() => void pollingRef(), prefs.syncIntervalSec * 1000);
    return () => clearInterval(handle);
  }, [pollingRef, prefs.autoSync, prefs.syncIntervalSec]);

  // Success/idle notes ("הכול מעודכן", "נוספו N הודעות") shouldn't linger forever
  // — clear them after a few seconds. Errors and in-flight notes stay put.
  useEffect(() => {
    if (!status || statusError || syncing || loadingOlder) return;
    const t = setTimeout(() => setStatus(null), 3500);
    return () => clearTimeout(t);
  }, [status, statusError, syncing, loadingOlder]);

  // Restore the last-used tab on mount (set to "all" for SSR to match, then
  // adjust on the client to avoid a hydration mismatch).
  useEffect(() => {
    const saved = sessionStorage.getItem("chats:tab");
    if (saved && TABS.some((t) => t.key === saved)) setTab(saved as TabKey);
  }, []);

  // Boot: show cached contacts instantly, then sync (initial on first login).
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [{ contacts }, { groups }] = await Promise.all([
          api.contacts(),
          api.groups(),
        ]);
        if (alive) {
          setContacts(contacts);
          setGroups(groups);
        }
      } catch {
        /* ignore — sync will populate */
      } finally {
        if (alive) setBooting(false);
      }
      await runSync(lastSyncAt ? t("chats.syncingNew") : t("chats.syncingFirst"));
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Debounced message search: as the query grows past 1 char, search the whole
  // mailbox (not just contact names) and show matching messages below.
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setMsgResults([]);
      setSearchingMsgs(false);
      return;
    }
    setSearchingMsgs(true);
    const handle = setTimeout(async () => {
      try {
        const { results } = await api.searchMessages(q);
        setMsgResults(results);
      } catch {
        setMsgResults([]);
      } finally {
        setSearchingMsgs(false);
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [search]);

  async function loadOlder() {
    setLoadingOlder(true);
    setStatusError(false);
    setStatus(t("chats.loadOlder"));
    try {
      const { newCount, done } = await api.syncOlder();
      await reload();
      // Distinguish "reached the bottom" from "this UID window was empty
      // (deleted mail) but older messages still exist" — the latter advances on
      // the next click, so don't tell the user there's nothing left.
      setStatus(
        newCount > 0
          ? t("chats.olderAdded", { count: newCount })
          : done
            ? t("chats.olderNone")
            : t("chats.olderMore"),
      );
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("common.loadFailed"));
    } finally {
      setLoadingOlder(false);
    }
  }

  // Hide archived + still-snoozed from the tabs; a search reveals everything so
  // an archived/snoozed chat can always be found again (and un-archived).
  // Contact tabs show only contacts you talk to 1:1 (hasDirect); a contact who
  // exists only inside a group surfaces under the Groups tab, not here.
  const visibleBase = useMemo(() => {
    const now = Date.now();
    return contacts.filter(
      (c) =>
        c.hasDirect && !c.archived && !(c.snoozedUntil != null && c.snoozedUntil > now),
    );
  }, [contacts]);

  const counts = useMemo(() => {
    const c = { all: visibleBase.length, person: 0, group: groups.length, channel: 0, bot: 0 };
    for (const x of visibleBase) {
      if (x.senderType === "channel") c.channel++;
      else if (x.senderType === "bot") c.bot++;
      else c.person++;
    }
    return c;
  }, [visibleBase, groups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter((g) => (g.subject ?? "").toLowerCase().includes(q));
  }, [groups, search]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = q ? contacts : visibleBase;
    // While searching, span every bucket — the message results below are already
    // mailbox-wide, so tab-scoping the contact matches would only hide hits.
    if (!q && tab !== "all") list = list.filter((c) => c.senderType === tab);
    if (q) {
      list = list.filter(
        (c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q),
      );
    }
    // Pinned first; a stable sort keeps recency order within each group.
    return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned));
  }, [contacts, visibleBase, search, tab]);

  async function applyState(
    contactId: string,
    patch: { pinned?: boolean; muted?: boolean; archived?: boolean; snoozedUntil?: number | null },
  ) {
    setMenuContact(null);
    // Optimistic: reflect the change at once, then reconcile from the server.
    setContacts((prev) =>
      prev.map((c) =>
        c.id === contactId
          ? {
              ...c,
              pinned: patch.pinned ?? c.pinned,
              muted: patch.muted ?? c.muted,
              archived: patch.archived ?? c.archived,
              snoozedUntil:
                patch.snoozedUntil !== undefined ? patch.snoozedUntil : c.snoozedUntil,
            }
          : c,
      ),
    );
    try {
      await api.contactState(contactId, patch);
      await reload();
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.actionFailed"));
      await reload();
    }
  }

  async function unsubscribe(contactId: string) {
    setMenuContact(null);
    setStatusError(false);
    setStatus(t("chats.unsubSending"));
    try {
      const res = await api.unsubscribe(contactId);
      if (res.method === "http" && res.url) {
        window.open(res.url, "_blank", "noopener");
        setStatus(t("chats.unsubOpened"));
      } else {
        setStatus(t("chats.unsubSent"));
      }
    } catch (e) {
      setStatusError(true);
      setStatus(e instanceof Error ? e.message : t("chats.unsubFailed"));
    }
  }

  return (
    <div className="app-screen relative mx-auto flex max-w-2xl flex-col" style={{ background: "var(--chat-panel)" }}>
      <Header
        title={t("app.name")}
        subtitle={accountEmail}
        actions={
          <>
            <LanguageButton />
            <button
              onClick={() => runSync(t("chats.syncing"))}
              disabled={syncing}
              className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
              aria-label={t("chats.sync")}
            >
              <RefreshCw className={`h-5 w-5 ${syncing ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={() => setShowProfile(true)}
              className="ms-1 flex shrink-0 items-center justify-center rounded-full active:opacity-80"
              aria-label={t("profile.title")}
              title={t("profile.title")}
            >
              <Avatar
                name={displayNameFor(displayName, accountEmail)}
                color={avatarColor(accountEmail)}
                email={accountEmail}
                size={34}
              />
            </button>
          </>
        }
      />

      {/* Search */}
      <div className="px-3 py-2" style={{ background: "var(--chat-header)" }}>
        <div
          className="flex items-center gap-2 rounded-full px-3"
          style={{ background: "var(--chat-panel)", border: "1px solid var(--border)" }}
        >
          <Search className="h-4 w-4 shrink-0" style={{ color: "var(--muted)" }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("chats.search")}
            className="h-9 w-full bg-transparent text-sm outline-none"
          />
          {search && (
            <button
              onClick={() => setSearch("")}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full active:bg-black/10"
              aria-label={t("chats.clearSearch")}
            >
              <X className="h-4 w-4" style={{ color: "var(--muted)" }} />
            </button>
          )}
        </div>
      </div>

      {/* Tabs — the same mailbox, split into people / channels / bots */}
      <div
        className="flex gap-1 overflow-x-auto px-2 pb-1.5"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        {TABS.map((tabDef) => {
          const active = tab === tabDef.key;
          const count = counts[tabDef.key];
          return (
            <button
              key={tabDef.key}
              onClick={() => selectTab(tabDef.key)}
              aria-pressed={active}
              className="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium"
              style={{
                background: active ? "var(--accent)" : "transparent",
                color: active ? "#fff" : "var(--muted)",
              }}
            >
              {t(tabDef.labelKey)}
              {count > 0 && (
                <span className="text-[11px]" style={{ opacity: 0.85 }}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {status && (
        <div
          className="flex items-center justify-center gap-2 py-1.5 text-xs"
          style={{
            background: statusError ? "#fee2e2" : "var(--chat-header)",
            color: statusError ? "#b91c1c" : "var(--muted)",
          }}
        >
          {(syncing || loadingOlder) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {statusError && <AlertCircle className="h-3.5 w-3.5" />}
          {status}
        </div>
      )}

      {/* List */}
      <div className="scroll-area flex-1 overflow-y-auto">
        {booting ? (
          <CenterMsg icon={<Loader2 className="h-8 w-8 animate-spin" />} text={t("common.loading")} />
        ) : (
          <>
            {tab === "group"
              ? filteredGroups.length > 0 && (
                  <ul>
                    {filteredGroups.map((g) => (
                      <GroupThreadRow key={g.threadId} group={g} />
                    ))}
                  </ul>
                )
              : filtered.length > 0 && (
                  <ul>
                    {filtered.map((c) => (
                      <ContactRow key={c.id} contact={c} onMenu={() => setMenuContact(c)} />
                    ))}
                  </ul>
                )}

            {/* Message search results (mailbox-wide) */}
            {search.trim().length >= 2 && (
              <div>
                <SectionHeader>{t("chats.section.messages")}</SectionHeader>
                {searchingMsgs && msgResults.length === 0 ? (
                  <div className="flex justify-center py-4" style={{ color: "var(--muted)" }}>
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : msgResults.length === 0 ? (
                  <p className="px-4 py-3 text-sm" style={{ color: "var(--muted)" }}>
                    {t("chats.noMessagesMatch")}
                  </p>
                ) : (
                  <ul>
                    {msgResults.map((r) => (
                      <MessageResultRow key={r.messageId} result={r} />
                    ))}
                  </ul>
                )}
              </div>
            )}

            {/* Load older — only on the unfiltered list */}
            {!search &&
              (tab === "group" ? filteredGroups.length > 0 : filtered.length > 0) && (
              <div className="p-3">
                <button
                  onClick={loadOlder}
                  disabled={loadingOlder}
                  className="flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-medium"
                  style={{ border: "1px solid var(--border)", color: "var(--muted)" }}
                >
                  {loadingOlder ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <History className="h-4 w-4" />
                  )}
                  {t("chats.loadOlder")}
                </button>
              </div>
            )}

            {/* Empty states */}
            {(tab === "group" ? filteredGroups.length === 0 : filtered.length === 0) &&
              !search && (
                <CenterMsg
                  icon={tab === "group" ? <Users className="h-10 w-10" /> : <Mail className="h-10 w-10" />}
                  text={
                    syncing
                      ? t("chats.syncing")
                      : tab === "group"
                        ? t("chats.empty.groups")
                        : tab === "channel"
                          ? t("chats.empty.channels")
                          : tab === "bot"
                            ? t("chats.empty.bots")
                            : t("chats.empty.contacts")
                  }
                />
              )}
            {filtered.length === 0 && !!search && search.trim().length < 2 && (
              <p className="px-4 py-3 text-sm" style={{ color: "var(--muted)" }}>
                {t("chats.noContactsMatch")}
              </p>
            )}
          </>
        )}
      </div>

      {menuContact && (
        <ActionSheet
          contact={menuContact}
          onClose={() => setMenuContact(null)}
          onApply={(patch) => applyState(menuContact.id, patch)}
          onUnsubscribe={() => unsubscribe(menuContact.id)}
        />
      )}

      {showSaved && <SavedOverlay onClose={() => setShowSaved(false)} />}

      {showProfile && (
        <ProfileSheet
          email={accountEmail}
          displayName={displayName}
          isAdmin={isAdmin}
          onClose={() => setShowProfile(false)}
          onOpenSaved={() => setShowSaved(true)}
        />
      )}

      {/* New conversation — compose FAB, its chat/group menu, and the overlay */}
      <button
        onClick={() => setCompose((c) => (c ? null : "menu"))}
        className="absolute bottom-5 z-30 flex h-14 w-14 items-center justify-center rounded-full text-white shadow-lg active:scale-95"
        style={{ background: "var(--accent)", insetInlineEnd: 20, boxShadow: "0 4px 14px rgba(0,0,0,0.35)" }}
        aria-label={t("chats.newConversation")}
        title={t("chats.newConversation")}
      >
        <Pencil className="h-6 w-6" />
      </button>

      {compose === "menu" && (
        <div className="absolute inset-0 z-30" onClick={() => setCompose(null)}>
          <div
            className="absolute bottom-24 flex flex-col items-end gap-2"
            style={{ insetInlineEnd: 20 }}
            onClick={(e) => e.stopPropagation()}
          >
            <FabMenuItem icon={<UserPlus className="h-5 w-5" style={{ color: "var(--accent)" }} />} label={t("chats.newChat")} onClick={() => setCompose("direct")} />
            <FabMenuItem icon={<Users className="h-5 w-5" style={{ color: "var(--accent)" }} />} label={t("chats.newGroup")} onClick={() => setCompose("group")} />
          </div>
        </div>
      )}

      {(compose === "direct" || compose === "group") && (
        <ComposeOverlay
          mode={compose}
          contacts={contacts}
          accountEmail={accountEmail}
          onClose={() => setCompose(null)}
        />
      )}
    </div>
  );
}

function FabMenuItem({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium active:scale-95"
      style={{
        background: "var(--chat-panel)",
        border: "1px solid var(--border)",
        color: "var(--fg)",
        boxShadow: "0 4px 14px rgba(0,0,0,0.35)",
      }}
    >
      {icon}
      {label}
    </button>
  );
}

function SectionHeader({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="px-4 py-1.5 text-xs font-semibold"
      style={{ background: "var(--chat-header)", color: "var(--muted)" }}
    >
      {children}
    </div>
  );
}

function MessageResultRow({ result }: { result: SearchResultDTO }) {
  const t = useT();
  const isOut = result.direction === "out";
  const who = isOut ? t("common.you2") : result.fromName || result.fromEmail || "";
  return (
    <li>
      <Link
        href={`/chats/${result.contactId}/${result.threadId}`}
        className="flex items-center gap-3 px-3 py-2.5 active:bg-black/5"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full"
          style={{ background: "var(--chat-bg)" }}
        >
          <MessageSquare className="h-5 w-5" style={{ color: "var(--accent)" }} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[14px] font-semibold" dir="auto">
              {result.subject?.trim() || t("common.noSubject")}
            </span>
            <span className="shrink-0 text-[11px]" style={{ color: "var(--muted)" }}>
              {formatListStamp(result.date)}
            </span>
          </div>
          <div className="truncate text-[13px]" style={{ color: "var(--muted)" }} dir="auto">
            {isOut ? (
              <span className="font-medium">{who}: </span>
            ) : (
              <ContactTooltip
                email={result.fromEmail}
                name={result.fromName}
                className="font-medium"
              >
                {who}:{" "}
              </ContactTooltip>
            )}
            {result.snippet}
          </div>
        </div>
      </Link>
    </li>
  );
}

function ContactRow({ contact, onMenu }: { contact: ContactDTO; onMenu: () => void }) {
  const t = useT();
  return (
    <li className="flex items-stretch" style={{ borderBottom: "1px solid var(--border)" }}>
      <Link
        href={`/chats/${contact.id}`}
        className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-3 active:bg-black/5"
      >
        <Avatar name={contact.name} color={contact.avatarColor} email={contact.email} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1">
              {contact.senderType === "channel" && (
                <Megaphone className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--muted)" }} />
              )}
              {contact.senderType === "bot" && (
                <Bot className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--muted)" }} />
              )}
              <ContactTooltip
                email={contact.email}
                name={contact.name}
                senderType={contact.senderType}
                className="truncate text-[15px] font-semibold"
              >
                {contact.name}
              </ContactTooltip>
            </span>
            <span
              className="flex shrink-0 items-center gap-1 text-[11px]"
              style={{ color: "var(--muted)" }}
            >
              {contact.pinned && <Pin className="h-3 w-3" style={{ fill: "currentColor" }} />}
              {formatListStamp(contact.lastMessageAt)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span
              className="flex min-w-0 items-center gap-1 text-[13px]"
              style={{ color: "var(--muted)" }}
              dir="auto"
            >
              {contact.muted && <BellOff className="h-3 w-3 shrink-0" />}
              <span className="truncate">{contact.lastSnippet || contact.email}</span>
            </span>
            {contact.unreadCount > 0 && (
              <span
                className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white"
                style={{ background: contact.muted ? "var(--muted)" : "var(--accent)" }}
              >
                {contact.unreadCount}
              </span>
            )}
          </div>
        </div>
      </Link>
      <button
        onClick={onMenu}
        className="flex w-10 shrink-0 items-center justify-center active:bg-black/10"
        style={{ color: "var(--muted)" }}
        aria-label={t("chats.chatActions")}
      >
        <MoreVertical className="h-5 w-5" />
      </button>
    </li>
  );
}

// A group conversation row in the Groups tab — its subject is the group's name,
// with a roster of participants, opening straight into the chat.
function GroupThreadRow({ group }: { group: GroupThreadDTO }) {
  const t = useT();
  const names = group.participants
    .map((p) => displayNameFor(p.name, p.address ?? ""))
    .filter(Boolean);
  const roster =
    names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "");
  return (
    <li>
      <Link
        href={`/chats/${group.contactId}/${group.threadId}`}
        className="flex items-center gap-3 px-3 py-2.5 active:bg-black/5"
        style={{ borderBottom: "1px solid var(--border)" }}
      >
        <div
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white"
          style={{ background: "var(--accent)" }}
        >
          <Users className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-[15px] font-semibold" dir="auto">
              {group.subject?.trim() || t("chats.groupChat")}
            </span>
            <span className="shrink-0 text-[11px]" style={{ color: "var(--muted)" }}>
              {formatListStamp(group.lastMessageAt)}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-[13px]" style={{ color: "var(--muted)" }} dir="auto">
              {group.snippet || roster || t("chats.participants", { count: group.participants.length + 1 })}
            </span>
            {group.unreadCount > 0 && (
              <span
                className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-bold text-white"
                style={{ background: "var(--accent)" }}
              >
                {group.unreadCount}
              </span>
            )}
          </div>
        </div>
      </Link>
    </li>
  );
}

// A few human-friendly snooze targets, computed in the browser's local time.
function snoozePresets(t: TFunction): { label: string; until: number }[] {
  const now = new Date();
  const at = (base: Date, hour: number) => {
    const d = new Date(base);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const nextWeek = new Date(now);
  nextWeek.setDate(now.getDate() + 7);
  return [
    { label: t("chats.snooze.3h"), until: now.getTime() + 3 * 3_600_000 },
    { label: t("chats.snooze.evening"), until: at(now, 20) },
    { label: t("chats.snooze.tomorrow"), until: at(tomorrow, 8) },
    { label: t("chats.snooze.nextWeek"), until: at(nextWeek, 8) },
  ].filter((p) => p.until > now.getTime());
}

function ActionSheet({
  contact,
  onClose,
  onApply,
  onUnsubscribe,
}: {
  contact: ContactDTO;
  onClose: () => void;
  onApply: (patch: {
    pinned?: boolean;
    muted?: boolean;
    archived?: boolean;
    snoozedUntil?: number | null;
  }) => void;
  onUnsubscribe: () => void;
}) {
  const t = useT();
  useOnEscape(onClose);
  const [mode, setMode] = useState<"main" | "snooze">("main");
  const snoozed = contact.snoozedUntil != null && contact.snoozedUntil > Date.now();
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40" />
      <div
        className="relative z-10 mx-auto w-full max-w-2xl rounded-t-2xl pb-2"
        style={{ background: "var(--chat-panel)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <ContactTooltip
          email={contact.email}
          name={contact.name}
          senderType={contact.senderType}
          className="block truncate px-4 pb-1 pt-3 text-sm font-semibold"
        >
          {contact.name}
        </ContactTooltip>
        {mode === "main" ? (
          <ul>
            <SheetItem
              icon={<Pin className="h-5 w-5" />}
              label={contact.pinned ? t("chats.menu.unpin") : t("chats.menu.pin")}
              onClick={() => onApply({ pinned: !contact.pinned })}
            />
            <SheetItem
              icon={<BellOff className="h-5 w-5" />}
              label={contact.muted ? t("chats.menu.unmute") : t("chats.menu.mute")}
              onClick={() => onApply({ muted: !contact.muted })}
            />
            {snoozed ? (
              <SheetItem
                icon={<Clock className="h-5 w-5" />}
                label={t("chats.menu.unsnooze")}
                onClick={() => onApply({ snoozedUntil: null })}
              />
            ) : (
              <SheetItem
                icon={<Clock className="h-5 w-5" />}
                label={t("chats.menu.snooze")}
                onClick={() => setMode("snooze")}
              />
            )}
            <SheetItem
              icon={
                contact.archived ? (
                  <ArchiveRestore className="h-5 w-5" />
                ) : (
                  <Archive className="h-5 w-5" />
                )
              }
              label={contact.archived ? t("chats.menu.unarchive") : t("chats.menu.archive")}
              onClick={() => onApply({ archived: !contact.archived })}
            />
            {contact.canUnsubscribe && (
              <SheetItem
                icon={<MailX className="h-5 w-5" />}
                label={t("chats.menu.unsubscribe")}
                onClick={onUnsubscribe}
              />
            )}
          </ul>
        ) : (
          <ul>
            {snoozePresets(t).map((p) => (
              <SheetItem
                key={p.label}
                icon={<Clock className="h-5 w-5" />}
                label={p.label}
                onClick={() => onApply({ snoozedUntil: p.until })}
              />
            ))}
            <SheetItem
              icon={<X className="h-5 w-5" />}
              label={t("common.back")}
              onClick={() => setMode("main")}
            />
          </ul>
        )}
      </div>
    </div>
  );
}

function SheetItem({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <li>
      <button
        onClick={onClick}
        className="flex w-full items-center gap-3 px-4 py-3 text-[15px] active:bg-black/5"
      >
        <span style={{ color: "var(--muted)" }}>{icon}</span>
        {label}
      </button>
    </li>
  );
}

// Every starred message in one place — the "saved messages" collection.
function SavedOverlay({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [saved, setSaved] = useState<SearchResultDTO[] | null>(null);
  useOnEscape(onClose);
  useEffect(() => {
    let alive = true;
    api
      .saved()
      .then((r) => alive && setSaved(r.saved))
      .catch(() => alive && setSaved([]));
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="font-semibold">{t("profile.savedMessages")}</span>
      </div>
      <div className="scroll-area flex-1 overflow-y-auto">
        {saved === null ? (
          <CenterMsg icon={<Loader2 className="h-8 w-8 animate-spin" />} text={t("common.loading")} />
        ) : saved.length === 0 ? (
          <CenterMsg
            icon={<Bookmark className="h-10 w-10" />}
            text={t("chats.savedEmpty")}
          />
        ) : (
          <ul>
            {saved.map((r) => (
              <MessageResultRow key={r.messageId} result={r} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function CenterMsg({ icon, text }: { icon: React.ReactNode; text: string }) {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      style={{ color: "var(--muted)" }}
    >
      {icon}
      <p className="text-sm">{text}</p>
    </div>
  );
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// Start a new conversation. One recipient → a 1:1 chat (with a new address you
// type, or an existing contact you pick); two or more → a real group (one email
// to a shared To-set, so everyone sees each other). The subject is the topic /
// group name. On send it creates the contact+thread and jumps into the chat.
function ComposeOverlay({
  mode,
  contacts,
  accountEmail,
  onClose,
}: {
  mode: "direct" | "group";
  contacts: ContactDTO[];
  accountEmail: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const { prefs, t } = usePrefs();
  const [recipients, setRecipients] = useState<{ address: string; name: string | null }[]>([]);
  const [input, setInput] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useOnEscape(onClose);

  const selfLc = accountEmail.toLowerCase();

  // Existing contacts matching what's typed (by name or address), minus those
  // already added and yourself — so an existing user is one tap away.
  const suggestions = useMemo(() => {
    const q = input.trim().toLowerCase();
    if (!q) return [];
    return contacts
      .filter(
        (c) =>
          c.email.toLowerCase() !== selfLc &&
          !recipients.some((r) => r.address === c.email.toLowerCase()) &&
          (c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q)),
      )
      .slice(0, 6);
  }, [input, contacts, recipients, selfLc]);

  function addRecipient(address: string, name: string | null) {
    const a = address.trim().toLowerCase();
    if (!a) return;
    if (a === selfLc) {
      setError(t("chats.errSelfRecipient"));
      return;
    }
    setError(null);
    setInput("");
    setRecipients((prev) => (prev.some((r) => r.address === a) ? prev : [...prev, { address: a, name }]));
  }
  function removeRecipient(addr: string) {
    setRecipients((prev) => prev.filter((r) => r.address !== addr));
  }
  // Turn the typed text into a recipient: a valid email goes in as-is, otherwise
  // the top contact suggestion (so typing a name + Enter picks that person).
  function commitTyped() {
    const a = input.trim().toLowerCase();
    if (!a) return;
    if (EMAIL_RE.test(a)) addRecipient(a, null);
    else if (suggestions.length) addRecipient(suggestions[0].email, suggestions[0].name);
    else setError(t("chats.errInvalidEmail"));
  }

  async function submit() {
    // Fold any half-typed recipient into the list before sending.
    let recips = recipients;
    const typed = input.trim().toLowerCase();
    if (typed) {
      if (EMAIL_RE.test(typed)) {
        if (typed === selfLc) {
          setError(t("chats.errSelfRecipient"));
          return;
        }
        if (!recips.some((r) => r.address === typed)) recips = [...recips, { address: typed, name: null }];
      } else if (suggestions.length) {
        const s = suggestions[0];
        const a = s.email.toLowerCase();
        if (!recips.some((r) => r.address === a)) recips = [...recips, { address: a, name: s.name }];
      } else {
        setError(t("chats.errInvalidEmail"));
        return;
      }
    }
    if (recips.length === 0) {
      setError(t("chats.errNoRecipient"));
      return;
    }
    if (!body.trim()) {
      setError(t("chats.errEmptyBody"));
      return;
    }
    setSending(true);
    setError(null);
    // Append the user's signature to the first message of a new conversation.
    const sig = prefs.signature.trim();
    const finalBody = sig ? `${body.trim()}\n\n${sig}` : body.trim();
    try {
      const res = await api.compose({
        to: recips.map((r) => ({ address: r.address, name: r.name })),
        subject: subject.trim(),
        body: finalBody,
      });
      router.push(`/chats/${res.contactId}/${res.threadId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("chats.errSendFailed"));
      setSending(false);
    }
  }

  const groupish = mode === "group" || recipients.length >= 2;

  return (
    <div className="fixed inset-0 z-50 flex flex-col" style={{ background: "var(--chat-panel)" }}>
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button onClick={onClose} aria-label={t("common.close")}>
          <X className="h-5 w-5" />
        </button>
        <span className="flex-1 font-semibold">{groupish ? t("chats.newGroup") : t("chats.newChat")}</span>
        <button
          onClick={submit}
          disabled={sending}
          className="flex items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
          style={{ background: "var(--accent)" }}
        >
          {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          {t("chats.send")}
        </button>
      </div>

      <div className="scroll-area flex-1 overflow-y-auto">
        {/* Recipients */}
        <div className="px-3 py-2.5" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[13px] font-medium" style={{ color: "var(--muted)" }}>
              {t("chats.to")}
            </span>
            {recipients.map((r) => (
              <span
                key={r.address}
                className="flex items-center gap-1 rounded-full px-2.5 py-1 text-[13px]"
                style={{ background: "var(--chat-header)" }}
                dir="ltr"
              >
                <span dir="auto">{r.name || r.address}</span>
                <button onClick={() => removeRecipient(r.address)} aria-label={t("chats.removeRecipient")}>
                  <X className="h-3.5 w-3.5" style={{ color: "var(--muted)" }} />
                </button>
              </span>
            ))}
            <input
              autoFocus
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  if (input.trim()) {
                    e.preventDefault();
                    commitTyped();
                  }
                } else if (e.key === "Backspace" && !input && recipients.length) {
                  removeRecipient(recipients[recipients.length - 1].address);
                }
              }}
              placeholder={recipients.length ? t("chats.addRecipientMore") : t("chats.recipientPlaceholder")}
              dir="auto"
              className="h-7 min-w-[150px] flex-1 bg-transparent text-sm outline-none"
            />
          </div>
          {recipients.length >= 2 && (
            <div className="mt-1.5 flex items-center gap-1 text-[11px]" style={{ color: "var(--muted)" }}>
              <Users className="h-3.5 w-3.5 shrink-0" />
              {t("chats.groupRecipientsHint", { count: recipients.length })}
            </div>
          )}
        </div>

        {/* Existing-contact suggestions */}
        {suggestions.length > 0 && (
          <ul style={{ borderBottom: "1px solid var(--border)" }}>
            {suggestions.map((c) => (
              <li key={c.id}>
                <button
                  onClick={() => addRecipient(c.email, c.name)}
                  className="flex w-full items-center gap-3 px-3 py-2 text-start active:bg-black/5"
                >
                  <Avatar name={c.name} color={c.avatarColor} email={c.email} size={36} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-medium" dir="auto">
                      {c.name}
                    </div>
                    <div className="truncate text-[12px]" style={{ color: "var(--muted)" }} dir="ltr">
                      {c.email}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}

        {/* Subject — the conversation topic (group name for a group) */}
        <input
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={groupish ? t("chats.subjectGroupPlaceholder") : t("chats.subjectPlaceholder")}
          dir="auto"
          className="w-full bg-transparent px-3 py-2.5 text-sm outline-none"
          style={{ borderBottom: "1px solid var(--border)" }}
        />

        {/* Body */}
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={t("chats.bodyPlaceholder")}
          dir="auto"
          className="min-h-[180px] w-full resize-none bg-transparent px-3 py-3 text-sm outline-none"
        />

        {error && (
          <div
            className="mx-3 my-2 rounded-lg px-3 py-2 text-center text-xs"
            style={{ background: "#fee2e2", color: "#b91c1c" }}
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
