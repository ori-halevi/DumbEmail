"use client";

import { useState } from "react";
import { Settings, Check } from "lucide-react";
import { useOnEscape } from "@/components/util/useOnEscape";
import { useBackClose } from "@/components/util/useBackClose";
import { THEMES, type ThemeKey } from "@/lib/themes";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import type { LangPref } from "@/lib/prefs/prefs";

const LANGS: LangPref[] = ["system", "he", "en"];

// Header button → a settings bottom-sheet for language + colour theme. Both are
// applied instantly (the prefs provider updates <html> live) and persisted to a
// cookie + the account in the DB, so they follow the user across devices.
export function ThemePicker() {
  const [open, setOpen] = useState(false);
  const { t } = usePrefs();

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
        aria-label={t("settings.title")}
        title={t("settings.title")}
      >
        <Settings className="h-5 w-5" />
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end" onClick={() => setOpen(false)}>
          <div className="absolute inset-0 bg-black/40" />
          <div
            className="relative z-10 mx-auto w-full max-w-2xl rounded-t-2xl pb-3"
            style={{ background: "var(--chat-panel)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <Sheet onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}

function Sheet({ onClose }: { onClose: () => void }) {
  const { prefs, setLang, setTheme, t } = usePrefs();
  useOnEscape(onClose);
  useBackClose(onClose);

  return (
    <div className="max-h-[80vh] overflow-y-auto">
      <div className="px-4 pb-1 pt-3 text-base font-bold">{t("settings.title")}</div>

      {/* Language */}
      <div className="px-4 pb-1 pt-3 text-xs font-semibold" style={{ color: "var(--muted)" }}>
        {t("settings.language")}
      </div>
      <ul>
        {LANGS.map((l) => (
          <li key={l}>
            <Row
              label={t(`lang.${l}`)}
              selected={prefs.lang === l}
              onClick={() => setLang(l)}
            />
          </li>
        ))}
      </ul>

      {/* Theme */}
      <div className="px-4 pb-1 pt-4 text-xs font-semibold" style={{ color: "var(--muted)" }}>
        {t("settings.theme")}
      </div>
      <ul>
        {THEMES.map((th) => (
          <li key={th.key}>
            <Row
              label={t(`theme.${th.key}`)}
              selected={prefs.theme === th.key}
              onClick={() => setTheme(th.key as ThemeKey)}
              swatch={th.swatch}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Row({
  label,
  selected,
  onClick,
  swatch,
}: {
  label: string;
  selected: boolean;
  onClick: () => void;
  swatch?: { bg: string; bubble: string; accent: string };
}) {
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 px-4 py-3 text-[0.9375rem] active:bg-black/5"
    >
      {swatch ? (
        <span
          className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full"
          style={{ background: swatch.bg, border: "1px solid var(--border)" }}
          aria-hidden
        >
          <span
            className="h-4 w-4 rounded-full"
            style={{ background: swatch.bubble, boxShadow: `0 0 0 2px ${swatch.accent}` }}
          />
        </span>
      ) : (
        <span className="w-9 shrink-0" aria-hidden />
      )}
      <span className="flex-1 text-start">{label}</span>
      {selected && <Check className="h-5 w-5" style={{ color: "var(--accent)" }} />}
    </button>
  );
}
