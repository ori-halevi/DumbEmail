"use client";

import { useState } from "react";
import { Link2, Unlink } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useT } from "@/components/prefs/PrefsProvider";
import { normalizeLinkUrl } from "@/components/util/editor-range";

// Asking "which address?" when the person turns selected words into a link.
//
// This replaces `window.prompt`, which was the last system dialog left in the
// composer. It did work, but it was a grey box in the system font with English
// OK/Cancel buttons, it knew nothing about the theme or about RTL, and — the
// part that actually cost us — it takes focus in a way a button cannot be
// stopped from doing, which is why the selection has to be saved by hand around
// it either way (see editor-range.ts).
//
// Shaped like RenameSheet on purpose: the same sheet, the same field, the same
// "here is what you are changing" line underneath, the same accent confirm. The
// person has met this screen before, which is the whole point.
export function LinkSheet({
  selectedText,
  initialUrl,
  onSubmit,
  onRemove,
  onClose,
}: {
  /** The words about to become a link — shown so it is obvious what is affected. */
  selectedText: string;
  /** The current href when the selection is ALREADY a link (edit, not add). */
  initialUrl?: string | null;
  /** Called with a normalized, followable URL. */
  onSubmit: (url: string) => void;
  /** Only passed when the selection is already a link. */
  onRemove?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const editing = !!initialUrl;
  const [value, setValue] = useState(initialUrl ?? "");
  const [bad, setBad] = useState(false);

  function commit() {
    const url = normalizeLinkUrl(value);
    if (!url) {
      // Refuse rather than insert a broken anchor — including the schemes
      // normalizeLinkUrl declines to create on someone's behalf.
      setBad(true);
      return;
    }
    onSubmit(url);
    onClose();
  }

  return (
    <BottomSheet onClose={onClose} title={t(editing ? "chat.link.editTitle" : "chat.link.title")}>
      <div className="px-4 pb-4 pt-1">
        <label className="mb-1 block text-[0.75rem] font-semibold" style={{ color: "var(--muted)" }}>
          {t("chat.link.urlLabel")}
        </label>
        <input
          autoFocus
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setBad(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={t("chat.link.placeholder")}
          className="w-full rounded-xl px-3 py-2.5 text-[0.9375rem] outline-none"
          style={{
            background: "var(--chat-bg)",
            border: `1px solid ${bad ? "#ef4444" : "var(--border)"}`,
          }}
          // A URL is an LTR run, so the FIELD is ltr — its own box, never inlined
          // into a Hebrew sentence (that is the bidi rule, and the reason the
          // label sits on its own line above instead of beside it).
          dir="ltr"
        />

        {bad && (
          <div className="mt-2 text-[0.8125rem]" style={{ color: "#ef4444" }}>
            {t("chat.link.invalid")}
          </div>
        )}

        {/* What is being linked, in small muted text — RenameSheet shows the name
            it is overriding in exactly this spot. */}
        {selectedText && (
          <div className="mt-2 truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="auto">
            {t("chat.link.textLabel")}: {selectedText}
          </div>
        )}
        <p className="mt-2 text-[0.75rem] leading-snug" style={{ color: "var(--muted)" }}>
          {t("chat.link.hint")}
        </p>

        <div className="mt-4 flex items-center gap-2">
          <button
            onClick={commit}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white active:scale-[0.99]"
            style={{ background: "var(--accent)" }}
          >
            <Link2 className="h-4 w-4" />
            {t(editing ? "chat.link.update" : "chat.link.apply")}
          </button>
          {onRemove && (
            <button
              onClick={() => {
                onRemove();
                onClose();
              }}
              className="flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium"
              style={{ border: "1px solid var(--border)", color: "var(--muted)" }}
            >
              <Unlink className="h-4 w-4" />
              {t("chat.link.remove")}
            </button>
          )}
        </div>
      </div>
    </BottomSheet>
  );
}
