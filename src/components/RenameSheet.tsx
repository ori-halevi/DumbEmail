"use client";

import { useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { useT } from "@/components/prefs/PrefsProvider";

// A small editor for a user-chosen alias (custom name) for a contact or group.
// The alias is local-only and shown in place of the default; the original name
// stays visible here so the user always sees what they're overriding. Submitting
// an empty field clears the alias (back to the original).
export function RenameSheet({
  title,
  original,
  current,
  onSave,
  onClose,
}: {
  /** Sheet heading — e.g. "Name for this contact" / "…group". */
  title: string;
  /** The default/real name being overridden (shown for reference). */
  original: string;
  /** The alias currently in effect, or null. */
  current: string | null;
  /** Persist the new alias. null = clear it (use the original again). */
  onSave: (name: string | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [value, setValue] = useState(current ?? "");

  function commit() {
    onSave(value.trim() || null);
    onClose();
  }

  return (
    <BottomSheet onClose={onClose} title={title}>
      <div className="px-4 pb-4 pt-1">
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
          }}
          maxLength={120}
          dir="auto"
          placeholder={t("rename.placeholder")}
          className="w-full rounded-xl px-3 py-2.5 text-[0.9375rem] outline-none"
          style={{ background: "var(--chat-bg)", border: "1px solid var(--border)" }}
        />

        {/* The original keeps its place, in small/muted text — what the alias hides. */}
        <div className="mt-2 truncate text-[0.75rem]" style={{ color: "var(--muted)" }} dir="auto">
          {t("rename.original")}: {original}
        </div>
        <p className="mt-2 text-[0.75rem] leading-snug" style={{ color: "var(--muted)" }}>
          {t("rename.hint")}
        </p>

        <div className="mt-4 flex items-center gap-2">
          <button
            onClick={commit}
            className="flex flex-1 items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-semibold text-white active:scale-[0.99]"
            style={{ background: "var(--accent)" }}
          >
            <Check className="h-4 w-4" />
            {t("common.save")}
          </button>
          {current && (
            <button
              onClick={() => {
                onSave(null);
                onClose();
              }}
              className="flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium"
              style={{ border: "1px solid var(--border)", color: "var(--muted)" }}
            >
              <RotateCcw className="h-4 w-4" />
              {t("rename.clear")}
            </button>
          )}
        </div>
      </div>
    </BottomSheet>
  );
}
