"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { MessageSquare, MessagesSquare, PanelLeftOpen } from "lucide-react";
import { useIsDesktop } from "@/components/util/useIsDesktop";
import {
  useDesktopLayout,
  LAYOUT_BOUNDS,
  LAYOUT_DEFAULTS,
} from "@/components/util/useDesktopLayout";
import { useT } from "@/components/prefs/PrefsProvider";
import { AccountProvider } from "@/components/screens/AccountContext";
import { ContactsScreen } from "@/components/screens/ContactsScreen";
import { ContactsRail } from "@/components/screens/ContactsRail";
import { ThreadsScreen } from "@/components/screens/ThreadsScreen";
import { ChatScreen } from "@/components/screens/ChatScreen";
import { PaneDivider } from "@/components/screens/PaneDivider";
import { OpfsLockBanner } from "@/components/util/OpfsLockBanner";
import { clientAll } from "@/lib/client/db/client-db";

// Is the open thread a group? A group is a single conversation, so the desktop
// shell must NOT show the middle "topics" column for it (that column lists a
// contact's 1:1 topics — meaningless, and confusing, for a group). The `?g=1` hint
// on group links gives an instant, flash-free answer for the click-through flow;
// the local-DB lookup then confirms it authoritatively for every other entry point
// (forward, search, deep-link, refresh).
function useThreadIsGroup(threadId: string | undefined, hint: boolean): boolean {
  const [isGroup, setIsGroup] = useState(hint);
  useEffect(() => {
    if (!threadId) {
      setIsGroup(false);
      return;
    }
    let alive = true;
    setIsGroup(hint); // paint the URL hint immediately, then confirm
    (async () => {
      try {
        const rows = await clientAll<{ is_group: number }>(
          "SELECT is_group FROM threads WHERE id = ? LIMIT 1",
          [threadId],
        );
        if (alive && rows.length) setIsGroup(rows[0].is_group === 1);
      } catch {
        /* DB not ready yet — keep the hint; a later render retries */
      }
    })();
    return () => {
      alive = false;
    };
  }, [threadId, hint]);
  return isGroup;
}

// The desktop multi-pane shell. It wraps every /chats/* route. On mobile it is a
// pass-through — the routed leaf (children) owns the single screen, exactly as
// before. On desktop (≥1024px) it ignores `children` and composes the spine
// side-by-side, deriving how many panes to show from the current URL depth:
//   /chats                     → full contacts list  + empty placeholder
//   /chats/[c]                 → avatar rail | topics | empty chat
//   /chats/[c]/[t]             → avatar rail | topics | conversation
// Navigation stays identical (the screens still push routes / render <Link>s);
// only this shell reinterprets the resulting URL as panes.
export function ChatsShell({
  accountEmail,
  displayName,
  isAdmin,
  lastSyncAt,
  initialIsDesktop,
  children,
}: {
  accountEmail: string;
  displayName: string | null;
  isAdmin: boolean;
  lastSyncAt: number | null;
  initialIsDesktop: boolean;
  children: React.ReactNode;
}) {
  const t = useT();
  const isDesktop = useIsDesktop(initialIsDesktop);
  const params = useParams();
  const searchParams = useSearchParams();
  const contactId = typeof params?.contactId === "string" ? params.contactId : undefined;
  const threadId = typeof params?.threadId === "string" ? params.threadId : undefined;
  const isGroup = useThreadIsGroup(threadId, searchParams?.get("g") === "1");

  // User-controlled, persisted pane geometry (widths + list-collapsed). Refs let
  // the resize seams measure the live pane edge, which is RTL-correct.
  const { layout, update } = useDesktopLayout();
  const contactsPaneRef = useRef<HTMLDivElement>(null);
  const topicsPaneRef = useRef<HTMLDivElement>(null);

  const divider = { borderInlineEnd: "1px solid var(--border)" } as const;

  // Compute the layout for the current breakpoint + URL depth, then render it under a
  // shared OPFS-lock banner (a fixed overlay, so it sits above every branch incl. the
  // mobile pass-through without disturbing their flow).
  let content: React.ReactNode;
  if (!isDesktop) {
    // Mobile: the untouched single-screen flow.
    content = children;
  } else if (!contactId) {
    // /chats — the full list, resizable, with room to breathe beside it.
    content = (
      <div className="desktop-shell flex w-full overflow-hidden" style={{ height: "100svh" }}>
        <div
          ref={contactsPaneRef}
          className="h-full shrink-0"
          style={{ width: layout.contactsW }}
        >
          <ContactsScreen
            accountEmail={accountEmail}
            displayName={displayName}
            isAdmin={isAdmin}
            lastSyncAt={lastSyncAt}
            paneMode
          />
        </div>
        <PaneDivider
          paneRef={contactsPaneRef}
          min={LAYOUT_BOUNDS.contacts.min}
          max={LAYOUT_BOUNDS.contacts.max}
          onResize={(w) => update({ contactsW: w })}
          onReset={() => update({ contactsW: LAYOUT_DEFAULTS.contactsW })}
        />
        <EmptyPane kind="topics" />
      </div>
    );
  } else {
    // /chats/[c] (+ /[t]) — (rail | full list) | topics | conversation. The leading
    // column is the user's choice: the full contacts list (with the open chat
    // highlighted, resizable, collapsible) or the compact icon rail.
    //
    // The middle topics column is shown only when it's meaningful: never for a group
    // (a group IS one conversation), and skippable while a thread is open via the
    // user's persisted `topicsCollapsed` toggle (a slim strip then reopens it). With
    // no thread selected the topics column always shows — it's how you pick one.
    const navPane = layout.navExpanded ? (
      <>
        <div ref={contactsPaneRef} className="h-full shrink-0" style={{ width: layout.contactsW }}>
          <ContactsScreen
            accountEmail={accountEmail}
            displayName={displayName}
            isAdmin={isAdmin}
            lastSyncAt={lastSyncAt}
            paneMode
            activeContactId={contactId}
          />
        </div>
        <PaneDivider
          paneRef={contactsPaneRef}
          min={LAYOUT_BOUNDS.contacts.min}
          max={LAYOUT_BOUNDS.contacts.max}
          onResize={(w) => update({ contactsW: w })}
          onReset={() => update({ contactsW: LAYOUT_DEFAULTS.contactsW })}
          onCollapse={() => update({ navExpanded: false })}
        />
      </>
    ) : (
      <div className="h-full w-[76px] shrink-0" style={divider}>
        <ContactsRail
          accountEmail={accountEmail}
          selectedContactId={contactId}
          onExpand={() => update({ navExpanded: true })}
        />
      </div>
    );

    const topicsCollapsed = !!threadId && layout.topicsCollapsed;
    const showTopics = !isGroup && !topicsCollapsed;

    content = (
      <div className="desktop-shell flex w-full overflow-hidden" style={{ height: "100svh" }}>
        {navPane}
        {showTopics ? (
          <>
            {/* Keyed per contact so a newly picked contact's topics settle in
                (.m-pane) — the rest of the shell stays perfectly still. */}
            <div
              key={contactId}
              ref={topicsPaneRef}
              className="m-pane h-full shrink-0"
              style={{ width: layout.topicsW }}
            >
              <ThreadsScreen
                key={contactId}
                contactId={contactId}
                accountEmail={accountEmail}
                paneMode
                selectedThreadId={threadId}
              />
            </div>
            <PaneDivider
              paneRef={topicsPaneRef}
              min={LAYOUT_BOUNDS.topics.min}
              max={LAYOUT_BOUNDS.topics.max}
              onResize={(w) => update({ topicsW: w })}
              onReset={() => update({ topicsW: LAYOUT_DEFAULTS.topicsW })}
              // The collapse chevron only when a thread is open (otherwise the topics
              // column is the only way to pick one).
              onCollapse={threadId ? () => update({ topicsCollapsed: true }) : undefined}
              collapseLabel={t("desktop.closeTopics")}
            />
          </>
        ) : !isGroup && topicsCollapsed ? (
          <TopicsReopenStrip onClick={() => update({ topicsCollapsed: false })} />
        ) : null}
        {/* Keyed per conversation: opening one settles it in (.m-pane). */}
        <div key={threadId ? `${contactId}/${threadId}` : "empty"} className="m-pane h-full min-w-0 flex-1">
          {threadId ? (
            <ChatScreen
              key={`${contactId}/${threadId}`}
              contactId={contactId}
              threadId={threadId}
              accountEmail={accountEmail}
              paneMode
            />
          ) : (
            <EmptyPane kind="chat" />
          )}
        </div>
      </div>
    );
  }

  return (
    <AccountProvider value={{ email: accountEmail, displayName, isAdmin, lastSyncAt }}>
      <OpfsLockBanner />
      {content}
    </AccountProvider>
  );
}

// The slim handle left behind when the topics column is collapsed — a full-height
// strip that reopens it, so the column is never lost with no way back.
function TopicsReopenStrip({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <button
      onClick={onClick}
      title={t("desktop.showTopics")}
      aria-label={t("desktop.showTopics")}
      className="group flex h-full w-6 shrink-0 items-center justify-center transition-colors hover:bg-black/5"
      style={{
        borderInlineEnd: "1px solid var(--border)",
        background: "var(--chat-panel)",
        color: "var(--muted)",
      }}
    >
      <PanelLeftOpen className="h-4 w-4 transition-transform group-hover:scale-110" />
    </button>
  );
}

// Friendly placeholder for a pane with nothing selected yet.
function EmptyPane({ kind }: { kind: "topics" | "chat" }) {
  const t = useT();
  return (
    <div
      className={`flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center ${kind === "chat" ? "chat-wallpaper" : ""}`}
      style={{ background: kind === "chat" ? "var(--chat-bg)" : "var(--chat-panel)", color: "var(--muted)" }}
    >
      {kind === "chat" ? (
        <MessageSquare className="h-12 w-12 opacity-40" />
      ) : (
        <MessagesSquare className="h-12 w-12 opacity-40" />
      )}
      <p className="max-w-xs text-sm">
        {kind === "chat" ? t("desktop.pickTopic") : t("desktop.pickContact")}
      </p>
    </div>
  );
}
