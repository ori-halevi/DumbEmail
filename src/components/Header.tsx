"use client";

import { useRouter } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { useT } from "@/components/prefs/PrefsProvider";
import { ConnectionBanner } from "@/components/ConnectionBanner";
import { Toaster } from "@/components/Toaster";
import { ReAuthSheet } from "@/components/ReAuthSheet";

// App bar. In RTL the "back" affordance points right.
export function Header({
  title,
  subtitle,
  back,
  backHref,
  start,
  actions,
  onTitleClick,
  forceLtr,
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
  // Pin this bar to LTR regardless of UI language — the app's own title bar is a
  // brand row (logo on the left, account on the right) and must never flip to RTL.
  forceLtr?: boolean;
}) {
  const router = useRouter();
  const t = useT();

  // Mirror the device/hardware Back exactly: pop the browser history to the
  // previous screen. The history is hierarchical — the app only pushes going DOWN
  // the spine (inbox → topics → chat) — so a pop lands on the parent, the same
  // place every time, and never jumps to some unrelated screen. Only the
  // degenerate "nothing to pop" case (a cold deep-link load with no in-app
  // history) falls back to the declared parent so the chevron is never a dead end.
  function goBack() {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
    } else {
      router.push(backHref ?? "/chats");
    }
  }

  return (
    <>
      {/* App-wide offline notice + error/warning toasts — stacked just above the bar,
          in flow, on every screen that renders the header. */}
      <ConnectionBanner />
      <Toaster />
      {/* Targeted re-auth prompt — shown app-wide when a relay call reports the
          active mailbox's credentials are missing from this browser. */}
      <ReAuthSheet />
      <header
        className="flex items-center gap-2 px-2 py-2 text-fg"
        dir={forceLtr ? "ltr" : undefined}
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
            {/* dir follows forceLtr. With dir="auto" this cell resolved RTL —
              one of the swap layers holds Hebrew — so the LTR brand row was
              laid out right-aligned, and when it outgrew the cell at a large
              system font it overflowed to the LEFT: the clip landed on the
              START of the wordmark, slicing "DumbEmail" into "bEmail" at the
              window edge. Overflow on the correct side at least cuts the end,
              which reads as an abbreviation. */}
            <div className="truncate text-base font-semibold leading-tight" dir={forceLtr ? "ltr" : "auto"}>{title}</div>
            {subtitle && (
              <div className="truncate text-xs" style={{ color: "var(--muted)" }} dir="auto">
                {subtitle}
              </div>
            )}
          </div>
        </button>
      ) : (
        <>
          {start}
          <div className="min-w-0 flex-1">
            {/* dir follows forceLtr. With dir="auto" this cell resolved RTL —
              one of the swap layers holds Hebrew — so the LTR brand row was
              laid out right-aligned, and when it outgrew the cell at a large
              system font it overflowed to the LEFT: the clip landed on the
              START of the wordmark, slicing "DumbEmail" into "bEmail" at the
              window edge. Overflow on the correct side at least cuts the end,
              which reads as an abbreviation. */}
            <div className="truncate text-base font-semibold leading-tight" dir={forceLtr ? "ltr" : "auto"}>{title}</div>
            {subtitle && (
              <div className="truncate text-xs" style={{ color: "var(--muted)" }} dir="auto">
                {subtitle}
              </div>
            )}
          </div>
        </>
      )}
        {/* min-w-0 so this cell can SHRINK. Without it flexbox gives it
            min-width:auto — the width of its content — and at a large system
            font the account block (name + address + avatar) took 234px of a
            384px bar, leaving the brand 114px for a 187px wordmark, which then
            spilled past the window edge and was sliced mid-letter. Measured on
            the phone; it is not visible at the default font size. */}
        {actions && <div className="flex min-w-0 shrink items-center gap-1">{actions}</div>}
      </header>
    </>
  );
}
