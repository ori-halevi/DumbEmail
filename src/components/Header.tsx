"use client";

import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";
import { ConnectionBanner } from "@/components/ConnectionBanner";

// App bar. In RTL the "back" affordance points right.
export function Header({
  title,
  subtitle,
  back,
  backHref,
  start,
  actions,
  onTitleClick,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  back?: boolean;
  backHref?: string;
  start?: React.ReactNode; // element shown right after the back button (e.g. avatar)
  actions?: React.ReactNode;
  // When set, the avatar + title/subtitle block becomes a button (e.g. tap the
  // contact panel to open their profile).
  onTitleClick?: () => void;
}) {
  const router = useRouter();
  const t = useT();

  // Back should land wherever the user actually came from — the Groups tab, a
  // search result, or the per-contact thread list — not a single hardcoded
  // parent. So prefer real browser history; `backHref` is only the fallback for
  // a direct load / opened-in-new-tab where there's no in-app history to pop.
  function goBack() {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else if (backHref) {
      router.push(backHref);
    } else {
      router.back();
    }
  }

  return (
    <>
      {/* App-wide offline notice — sits just under the bar, in flow, on every screen */}
      <ConnectionBanner />
      <header
        className="flex items-center gap-2 px-2 py-2 text-fg"
        style={{ background: "var(--chat-header)", borderBottom: "1px solid var(--border)" }}
      >
        {back && (
        <button
          onClick={goBack}
          className="flex h-9 w-9 items-center justify-center rounded-full active:bg-black/10"
          aria-label={t("common.back")}
        >
          <ChevronRight className="h-6 w-6" />
        </button>
      )}
      {onTitleClick ? (
        <button
          onClick={onTitleClick}
          className="flex min-w-0 flex-1 items-center gap-2 text-start active:opacity-70"
        >
          {start}
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold leading-tight">{title}</div>
            {subtitle && (
              <div className="truncate text-xs" style={{ color: "var(--muted)" }}>
                {subtitle}
              </div>
            )}
          </div>
        </button>
      ) : (
        <>
          {start}
          <div className="min-w-0 flex-1">
            <div className="truncate text-base font-semibold leading-tight">{title}</div>
            {subtitle && (
              <div className="truncate text-xs" style={{ color: "var(--muted)" }}>
                {subtitle}
              </div>
            )}
          </div>
        </>
      )}
        {actions && <div className="flex items-center gap-1">{actions}</div>}
      </header>
    </>
  );
}
