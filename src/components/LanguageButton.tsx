"use client";

import { useState } from "react";
import { Globe, Check } from "lucide-react";
import { BottomSheet, SheetRow } from "@/components/ui/BottomSheet";
import { usePrefs } from "@/components/prefs/PrefsProvider";
import type { LangPref } from "@/lib/prefs/prefs";

const LANGS: LangPref[] = ["system", "he", "en"];

// A header globe button that opens a quick language switcher. Kept top-level (not
// buried in a menu) so changing language is always one tap away. The choice is
// applied live by the prefs provider and synced to the account.
export function LanguageButton() {
  const [open, setOpen] = useState(false);
  const { prefs, setLang, t } = usePrefs();

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
        aria-label={t("settings.language")}
        title={t("settings.language")}
      >
        <Globe className="h-5 w-5" />
      </button>

      {open && (
        <BottomSheet onClose={() => setOpen(false)} title={t("settings.language")}>
          <ul>
            {LANGS.map((l) => (
              <li key={l}>
                <SheetRow
                  label={t(`lang.${l}`)}
                  trailing={
                    prefs.lang === l ? (
                      <Check className="h-5 w-5" style={{ color: "var(--accent)" }} />
                    ) : undefined
                  }
                  onClick={() => {
                    setLang(l);
                    setOpen(false);
                  }}
                />
              </li>
            ))}
          </ul>
        </BottomSheet>
      )}
    </>
  );
}
