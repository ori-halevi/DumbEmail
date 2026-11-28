"use client";

import { useEffect, useRef } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useT, useLocale } from "@/components/prefs/PrefsProvider";
import { useAnimatedClose } from "@/components/util/useAnimatedClose";
import { useBackClose } from "@/components/util/useBackClose";
import { useOnEscape } from "@/components/util/useOnEscape";

// Naming the conversation: one step, once, before it exists.
//
// WHY A STEP OF ITS OWN. A subject belongs to each MESSAGE, not to a thread,
// and a message that has been delivered cannot be edited — so whatever goes
// in here is what every recipient will see for this conversation, for ever.
// Sending a later message under a different subject does not rename anything:
// it keeps the threading headers, but Gmail splits a conversation whose
// subject changed, so the other side may simply see a second conversation.
// The one moment this can honestly be asked is before the first message, and
// asking it in a field inside the chat would say the opposite — that it is
// something you can go back and fix.
//
// It is the same step for a group and for one person, because it is the same
// field: a group's "name" IS the subject its first message carries.
//
// Back goes to whoever opened this and keeps what was typed — the caller holds
// the value, so stepping back and forth between people and name costs nothing.

export function NameConversation({
  value,
  onChange,
  onBack,
  onDone,
  who,
  isGroup,
}: {
  value: string;
  onChange: (next: string) => void;
  /** Back out to the step before this one (the people picker). */
  onBack: () => void;
  /** Go on into the conversation. */
  onDone: () => void;
  /** Who it is with, shown so the person knows what they are naming. */
  who: string;
  isGroup: boolean;
}) {
  const t = useT();
  const locale = useLocale();
  const { closing, requestClose } = useAnimatedClose(onBack);
  useOnEscape(requestClose);
  useBackClose(requestClose);
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const BackIcon = locale === "he" ? ArrowRight : ArrowLeft;
  const ready = value.trim().length > 0;

  return (
    <div
      className="m-screen fixed inset-0 z-[60] flex flex-col"
      data-closing={closing || undefined}
      style={{ background: "var(--chat-panel)", color: "var(--fg)" }}
    >
      <div
        className="flex items-center gap-3 px-3 py-3"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        <button type="button" onClick={requestClose} aria-label={t("common.back")}>
          <BackIcon className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">
            {isGroup ? t("name.groupTitle") : t("name.topicTitle")}
          </div>
          <div className="truncate text-xs" dir="auto" style={{ color: "var(--muted)" }}>
            {who}
          </div>
        </div>
        <button
          type="button"
          onClick={onDone}
          disabled={!ready}
          aria-label={t("common.continue")}
          className="flex h-10 w-10 items-center justify-center rounded-full disabled:opacity-40"
          style={{ background: "var(--accent)", color: "#fff" }}
        >
          <Check className="h-5 w-5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-5">
        <input
          ref={inputRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && ready) onDone();
          }}
          placeholder={isGroup ? t("name.groupPlaceholder") : t("name.topicPlaceholder")}
          dir="auto"
          className="w-full rounded-xl px-3 py-3 text-base outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />
        {/* The one thing worth saying here, and it is not a warning for its own
            sake: this is the only moment it can be chosen. */}
        <p className="mt-3 text-[0.8125rem] leading-relaxed" style={{ color: "var(--muted)" }}>
          {isGroup ? t("name.groupHint") : t("name.topicHint")}
        </p>
        {/* Always, not after a first keystroke. The ✓ is disabled until
            there is a name, and the one line that explains why used to be
            gated on having typed — so the person who arrives, reads, and taps
            ✓ to get on with it got nothing at all: no movement, no message,
            no way to know the tap registered. */}
        {!ready && (
          <p className="mt-2 text-[0.75rem]" style={{ color: "var(--muted)" }}>
            {t("name.required")}
          </p>
        )}
      </div>
    </div>
  );
}
