"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { EyeOff, Image as ImageIcon, Maximize2 } from "lucide-react";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { toReaderHtml } from "@/lib/mail/reader";
import { EmailSourceView } from "@/components/EmailSourceView";

// Shared rich-email renderer — used by the chat bubbles AND the Spam/Trash reader.
// Input HTML must already be server-sanitized (see sanitizeEmailHtml): remote
// images held back as data-blocked-src, only a safe inline subset of tags.

function EmailChip({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.6875rem] font-medium transition-opacity hover:opacity-80"
      style={{ background: "rgba(0,0,0,0.06)", color: "var(--muted)" }}
    >
      {icon}
      {label}
    </button>
  );
}

// A two-state segmented toggle for how a rich email renders: "נקי" (the clean,
// in-theme reader projection) vs "מקורי" (the faithful designed paper render).
function ViewToggle({
  view,
  onChange,
}: {
  view: "paper" | "reader";
  onChange: (v: "paper" | "reader") => void;
}) {
  const t = useT();
  const seg = (v: "paper" | "reader", label: string) => {
    const active = view === v;
    return (
      <button
        onClick={() => onChange(v)}
        aria-pressed={active}
        className="px-2.5 py-0.5 text-[0.6875rem] font-medium transition-colors"
        style={
          active
            ? { background: "var(--accent)", color: "var(--accent-text)" }
            : { color: "var(--muted)" }
        }
      >
        {label}
      </button>
    );
  };
  return (
    <div
      className="inline-flex overflow-hidden rounded-full"
      style={{ border: "1px solid var(--border)" }}
      role="group"
      aria-label={t("chat.viewToggle")}
    >
      {seg("reader", t("chat.viewClean"))}
      {seg("paper", t("chat.viewOriginal"))}
    </div>
  );
}

// The email-body toolbar — the view toggle, a show/hide-images toggle (paper
// view only), and "show original". Rendered above the body, and again below it
// for long mail so the controls are always within reach.
function EmailControls({
  canReader,
  view,
  onView,
  showImages,
  imagesShown,
  onToggleImages,
  showSource,
  onSource,
}: {
  canReader: boolean;
  view: "paper" | "reader";
  onView: (v: "paper" | "reader") => void;
  showImages: boolean;
  imagesShown: boolean;
  onToggleImages: () => void;
  showSource: boolean;
  onSource: () => void;
}) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {canReader && <ViewToggle view={view} onChange={onView} />}
      {showImages && (
        <EmailChip
          icon={imagesShown ? <EyeOff className="h-3 w-3" /> : <ImageIcon className="h-3 w-3" />}
          label={imagesShown ? t("chat.hideImages") : t("chat.showImages")}
          onClick={onToggleImages}
        />
      )}
      {showSource && (
        <EmailChip icon={<Maximize2 className="h-3 w-3" />} label={t("chat.showOriginal")} onClick={onSource} />
      )}
    </div>
  );
}

// Renders sanitized email HTML with a toolbar: a clean/original view toggle, a
// reversible show/hide for held-back remote images, and "show original".
export function HtmlBody({
  html,
  className,
  style,
  messageId,
  loadSource,
}: {
  html: string;
  className?: string;
  style?: React.CSSProperties;
  // "Show original" (the faithful iframe view) is offered when EITHER a cached
  // messageId is given (chat bubbles) OR a loadSource resolver is (live Spam/Trash
  // messages, which aren't cached). On the main body only.
  messageId?: string;
  loadSource?: () => Promise<string>;
}) {
  const { prefs } = usePrefs();
  const ref = useRef<HTMLDivElement>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  // Whether held-back remote images are currently shown — seeded from the global
  // "always load images" pref, but a reversible per-message toggle either way.
  const [imagesShown, setImagesShown] = useState(prefs.loadRemoteImages);
  // Inline render mode for rich mail: "paper" = the faithful white-canvas render;
  // "reader" = a clean, color-stripped, linearized projection in the app theme.
  const [view, setView] = useState<"paper" | "reader">("paper");
  const blocked = useMemo(() => html.includes("data-blocked-src"), [html]);
  // "Rich" = the sender used table layout, images, or explicit colours — mail
  // authored for a white page. Such bodies get the white "paper" canvas so their
  // dark-on-white text stays readable in our themed (often dark) bubble. Plain
  // text bodies keep inheriting the bubble, where they already read fine. Only
  // the main body (default styling) gets paper; the quoted variant passes its
  // own className and stays inline.
  //
  // Key off table/image/colour specifically — NOT "any style attribute". The body
  // now arrives in fidelity form (see renderBody), so plain mail keeps harmless
  // layout styles (an Outlook `margin:0`, a font-family); those must NOT drag a
  // plain message onto the white card. `color:` matches text/background/border
  // colour alike — the signals that actually collide with a themed bubble.
  const rich = useMemo(() => /<table[\s>]|<img\b|color:/i.test(html), [html]);

  // Follow the global "always load images" pref when it changes in Settings.
  useEffect(() => {
    setImagesShown(prefs.loadRemoteImages);
  }, [prefs.loadRemoteImages]);

  // Rich main bodies (the quoted variant passes its own className) can switch
  // between the faithful paper render and the clean reader projection, and open
  // the fully-faithful "show original" iframe.
  const canReader = rich && !className;
  const showSource = canReader && (!!messageId || !!loadSource);
  const readerHtml = useMemo(() => (canReader ? toReaderHtml(html) : html), [canReader, html]);
  // The images control only makes sense in paper view (reader strips them).
  const showImagesBtn = view === "paper" && blocked;
  // Reversibly swap held-back URLs into src when images are shown; toggling off
  // just re-renders the original blocked markup (CSS hides it again).
  const paperHtml = useMemo(
    () =>
      imagesShown && blocked
        ? html.replace(/data-blocked-src=/g, 'loading="lazy" referrerpolicy="no-referrer" src=')
        : html,
    [imagesShown, blocked, html],
  );
  const displayHtml = view === "reader" && canReader ? readerHtml : paperHtml;
  const paper = rich && (!canReader || view === "paper");
  const hasControls = canReader || showImagesBtn || showSource;

  // Repeat the toolbar at the foot only for tall bodies — so you don't have to
  // scroll back up to switch views — while short mail isn't double-barred.
  // Measured live with a ResizeObserver, since images load late and grow it.
  const [tall, setTall] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasControls) {
      setTall(false);
      return;
    }
    const measure = () => setTall(el.scrollHeight > 320);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasControls, displayHtml]);

  const controls = hasControls ? (
    <EmailControls
      canReader={canReader}
      view={view}
      onView={setView}
      showImages={showImagesBtn}
      imagesShown={imagesShown}
      onToggleImages={() => setImagesShown((v) => !v)}
      showSource={showSource}
      onSource={() => setSourceOpen(true)}
    />
  ) : null;

  return (
    <>
      {controls && <div className="mb-1.5">{controls}</div>}
      <div
        ref={ref}
        className={className ?? `email-html text-[1rem] leading-relaxed${paper ? " email-paper" : ""}`}
        style={style}
        dir="auto"
        dangerouslySetInnerHTML={{ __html: displayHtml }}
      />
      {controls && tall && (
        <div className="mt-1.5 pt-1.5" style={{ borderTop: "1px solid var(--border)" }}>
          {controls}
        </div>
      )}
      {sourceOpen && (messageId || loadSource) && (
        <EmailSourceView messageId={messageId} load={loadSource} onClose={() => setSourceOpen(false)} />
      )}
    </>
  );
}
