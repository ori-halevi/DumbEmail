"use client";

import { useParams } from "next/navigation";
import { MessageSquare, MessagesSquare } from "lucide-react";
import { useIsDesktop } from "@/components/util/useIsDesktop";
import { useT } from "@/components/prefs/PrefsProvider";
import { ContactsScreen } from "@/components/screens/ContactsScreen";
import { ContactsRail } from "@/components/screens/ContactsRail";
import { ThreadsScreen } from "@/components/screens/ThreadsScreen";
import { ChatScreen } from "@/components/screens/ChatScreen";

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
  const isDesktop = useIsDesktop(initialIsDesktop);
  const params = useParams();
  const contactId = typeof params?.contactId === "string" ? params.contactId : undefined;
  const threadId = typeof params?.threadId === "string" ? params.threadId : undefined;

  // Mobile: the untouched single-screen flow.
  if (!isDesktop) return <>{children}</>;

  const divider = { borderInlineEnd: "1px solid var(--border)" } as const;

  // /chats — the full list, with room to breathe beside it.
  if (!contactId) {
    return (
      <div className="desktop-shell flex w-full overflow-hidden" style={{ height: "100svh" }}>
        <div className="h-full w-[380px] shrink-0" style={divider}>
          <ContactsScreen
            accountEmail={accountEmail}
            displayName={displayName}
            isAdmin={isAdmin}
            lastSyncAt={lastSyncAt}
            paneMode
          />
        </div>
        <EmptyPane kind="topics" />
      </div>
    );
  }

  // /chats/[c] (+ /[t]) — rail | topics | conversation.
  return (
    <div className="desktop-shell flex w-full overflow-hidden" style={{ height: "100svh" }}>
      <div className="h-full w-[76px] shrink-0" style={divider}>
        <ContactsRail accountEmail={accountEmail} selectedContactId={contactId} />
      </div>
      <div className="h-full w-[360px] shrink-0" style={divider}>
        <ThreadsScreen
          key={contactId}
          contactId={contactId}
          accountEmail={accountEmail}
          paneMode
          selectedThreadId={threadId}
        />
      </div>
      <div className="h-full min-w-0 flex-1">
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
