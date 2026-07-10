"use client";

import { PenLine, MessageSquare, Trash2 } from "lucide-react";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { useT } from "@/components/prefs/PrefsProvider";
import { formatListStamp } from "@/lib/client/format";
import type { DraftsSpaceEntry } from "@/lib/client/local-first";

// The dedicated "טיוטות" space: every draft in the real mailbox, chat-native.
// Reply-drafts (bound to an existing conversation) open that chat; new-conversation
// drafts — the ones that would BE the first message — open a prefilled composer. A
// draft is never a sent bubble: this list is the honest home for "not sent yet".
export function DraftsSheet({
  drafts,
  onClose,
  onOpenReply,
  onOpenNew,
  onDelete,
}: {
  drafts: DraftsSpaceEntry[];
  onClose: () => void;
  // Reply-draft → navigate to its conversation (contactId + threadId).
  onOpenReply: (contactId: string, threadId: string) => void;
  // New-conversation draft → compose to its recipient, prefilled from the draft.
  onOpenNew: (draft: DraftsSpaceEntry) => void;
  onDelete: (draft: DraftsSpaceEntry) => void;
}) {
  const t = useT();
  const recipientLabel = (d: DraftsSpaceEntry) => {
    const r = d.to[0];
    const name = r?.name?.trim() || r?.address || "";
    return d.to.length > 1 ? `${name} +${d.to.length - 1}` : name;
  };
  return (
    <BottomSheet onClose={onClose} title={t("drafts.spaceTitle")} tall>
      {drafts.length === 0 && (
        <div className="px-4 py-8 text-center text-sm" style={{ color: "var(--muted)" }}>
          {t("drafts.empty")}
        </div>
      )}
      {drafts.map((d) => {
        const isReply = !!(d.threadId && d.contactId);
        // Reply → conversation subject; new → who it's addressed to.
        const heading = isReply
          ? d.subject?.trim() || t("drafts.reply")
          : recipientLabel(d) || t("drafts.newConversation");
        return (
          <div key={`${d.mailbox}:${d.uid}`} className="flex items-stretch">
            <div className="min-w-0 flex-1">
              <SheetRow
                icon={
                  isReply ? (
                    <MessageSquare className="h-5 w-5" />
                  ) : (
                    <PenLine className="h-5 w-5" />
                  )
                }
                label={
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 truncate" dir="auto">
                      {heading}
                    </span>
                    <span className="shrink-0 text-[0.6875rem]" style={{ color: "var(--muted)" }}>
                      {formatListStamp(d.date)}
                    </span>
                  </span>
                }
                sub={
                  <span dir="auto">
                    {/* A new-conversation draft with a subject shows it above the body. */}
                    {!isReply && d.subject?.trim() ? `${d.subject.trim()} · ` : ""}
                    {d.preview || t("chats.draftLabel")}
                  </span>
                }
                onClick={() =>
                  isReply ? onOpenReply(d.contactId!, d.threadId!) : onOpenNew(d)
                }
              />
            </div>
            <button
              type="button"
              onClick={() => onDelete(d)}
              aria-label={t("chat.delete")}
              className="flex w-12 shrink-0 items-center justify-center"
              style={{ color: "var(--muted)" }}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </BottomSheet>
  );
}
