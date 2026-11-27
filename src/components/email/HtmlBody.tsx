"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Image as ImageIcon, ImageOff } from "lucide-react";
import { usePrefs, useT } from "@/components/prefs/PrefsProvider";
import { toReaderHtml } from "@/lib/mail/reader";
import { linkifyHtml } from "@/lib/mail/linkify";
import { EmailSourceView } from "@/components/EmailSourceView";

// Shared rich-email renderer — used by the chat bubbles AND the Spam/Trash reader.
// Input HTML must already be server-sanitized (see sanitizeEmailHtml): remote
// images held back as data-blocked-src, only a safe inline subset of tags.

// An icon that IS the state, not a worded chip — the same control as the one
// in the expanded view, so the two places where a mail's images are turned on
// and off look and behave alike. Its two states are a picture; naming them in
// words cost a line of the bubble to say what the icon already says.
function ImagesToggle({ shown, onClick }: { shown: boolean; onClick: () => void }) {
  const t = useT();
  const label = shown ? t("chat.hideImages") : t("chat.showImages");
  return (
    <button
      onClick={onClick}
      aria-pressed={shown}
      aria-label={label}
      title={label}
      className="flex h-6 w-6 items-center justify-center rounded-full transition-opacity hover:opacity-80"
      style={{
        background: "rgba(0,0,0,0.06)",
        color: shown ? "var(--accent)" : "var(--muted)",
      }}
    >
      {shown ? <ImageIcon className="h-3.5 w-3.5" /> : <ImageOff className="h-3.5 w-3.5" />}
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

// The email-body toolbar — the view toggle and a show/hide-images toggle (paper
// view only). Rendered above the body, and again below it for long mail so the
// controls are always within reach.
//
// There is no "expand" chip any more: the body itself opens the full view when
// tapped. The chip was a 11px target for the one action people reach for most,
// next to a mail that looked tappable and was not.
function EmailControls({
  canReader,
  view,
  onView,
  showImages,
  imagesShown,
  onToggleImages,
}: {
  canReader: boolean;
  view: "paper" | "reader";
  onView: (v: "paper" | "reader") => void;
  showImages: boolean;
  imagesShown: boolean;
  onToggleImages: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {canReader && <ViewToggle view={view} onChange={onView} />}
      {showImages && <ImagesToggle shown={imagesShown} onClick={onToggleImages} />}
    </div>
  );
}

// Renders sanitized email HTML with a toolbar: a clean/original view toggle, a
// reversible show/hide for held-back remote images, and "show original".
export function HtmlBody({
  html: sanitizedHtml,
  className,
  style,
  messageId,
  loadSource,
  subject,
  mailbox,
  imapUid,
}: {
  html: string;
  className?: string;
  style?: React.CSSProperties;
  // "Show original" (the faithful iframe view) is offered when EITHER a cached
  // messageId is given (chat bubbles) OR a loadSource resolver is (live Spam/Trash
  // messages, which aren't cached). On the main body only.
  messageId?: string;
  loadSource?: () => Promise<string>;
  /** The mail's subject — only used to name a PDF saved from the full view. */
  subject?: string | null;
  /** Where the message lives in IMAP, for the "save as a mail file" export. */
  mailbox?: string | null;
  imapUid?: number | null;
}) {
  const { prefs } = usePrefs();
  const t = useT();
  // A URL that's only TEXT inside the markup (anything typed in a composer that
  // sends HTML — ours included) becomes a link, like it does in a plain-text body.
  const html = useMemo(() => linkifyHtml(sanitizedHtml), [sanitizedHtml]);
  const ref = useRef<HTMLDivElement>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  // Whether held-back remote images are currently shown — seeded from the global
  // "always load images" pref, but a reversible per-message toggle either way.
  //
  // This is the ONLY place a held-back image actually gets fetched: the server
  // always ships remote images blocked (see SanitizeOptions.blockRemoteImages) and
  // this component reveals them, on the reader's device, per the reader's own
  // preference — which defaults to ON since 2026-07-31. Revealing an image pings
  // the sender's server, telling them the mail was opened (and when, and from
  // where) — the same family of read-signal as an MDN receipt, which is why the
  // toggle stays here per message even when the global default is on.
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
  // Projected ONLY when the reader view is actually on screen. It used to be
  // computed for every rich body the moment it mounted, so the cost of a heavy
  // marketing mail was paid by every reader — including the majority who never
  // leave the default "paper" view. Laziness also keeps a pathological body from
  // blocking the render of a message nobody asked to re-project.
  const wantReader = view === "reader" && canReader;
  const readerHtml = useMemo(() => (wantReader ? toReaderHtml(html) : null), [wantReader, html]);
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
  const displayHtml = wantReader ? (readerHtml ?? html) : paperHtml;
  const paper = rich && (!canReader || view === "paper");
  // Tapping the mail opens the full view only where the mail is SHRUNK to fit
  // the bubble — which is what makes its own links too small to mean anything.
  const tapToExpand = showSource && paper;
  const hasControls = canReader || showImagesBtn || showSource;

  // ── Fit the email to the BUBBLE, instead of the bubble to the email ─────────
  //
  // A designed email is authored for a fixed page width (almost always ~600px,
  // baked into its own <table width="600">). The bubble is sized to the device.
  // Those two don't agree, so the bubble used to act as a little WINDOW onto the
  // mail: you saw a slice of it and dragged sideways for the rest.
  //
  // Now the bubble wins on WIDTH (never on length): the whole body is shrunk by
  // one uniform factor until it fits, and stays as tall as it needs to be — a
  // long email is simply a long bubble you scroll past like any other message.
  //
  // NOTHING INSIDE THE EMAIL IS TOUCHED. We do not rewrite widths, drop the table
  // layout, re-wrap text or resize fonts — that would be us redesigning someone
  // else's mail, and it breaks exactly the layouts this "paper" view exists to be
  // faithful to. `zoom` on the wrapper is a pure optical scale: identical
  // rendering, smaller. If the result is too small to read comfortably, "הרחב"
  // (the old "show original") opens it full-size — that is the escape hatch this
  // whole trade-off is built around.
  //
  // Only paper view is fitted. The reader projection is already fluid text and
  // the quoted variant (className) inherits the bubble — neither overflows.
  const fitRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const fit = fitRef.current;
    if (!fit) return;
    if (!paper) {
      fit.style.zoom = "";
      return;
    }
    // `zoom` (unlike transform: scale) shrinks the LAYOUT, so the bubble ends up
    // exactly as tall as the scaled mail with no manual height math and no
    // transform-origin/RTL trap. Supported by every current engine; where it
    // isn't, we simply leave the body alone and the paper's overflow-x keeps the
    // old side-scroll behaviour rather than clipping content away.
    if (typeof CSS === "undefined" || !CSS.supports?.("zoom", "0.5")) return;

    let applied = 1;
    const measure = () => {
      // ALWAYS measure unzoomed. scrollWidth under an applied zoom is a different
      // number in a different unit space, and feeding that back in would make the
      // scale creep down a little more on every pass.
      fit.style.zoom = "1";
      const natural = fit.scrollWidth; // what the designer laid the mail out at
      const avail = fit.clientWidth; // what the bubble is willing to give it
      const k = natural > avail && natural > 0 ? avail / natural : 1;
      // Re-apply only on a real change (>1%), so an image finishing its download
      // can't start a shrink-a-hair-then-remeasure ping-pong.
      if (Math.abs(k - applied) > 0.01 || k === 1) {
        applied = k;
        fit.style.zoom = k < 1 ? String(k) : "";
      } else {
        fit.style.zoom = applied < 1 ? String(applied) : "";
      }
      // ── and give the horizontal axis back when nothing is scrolling ────────
      //
      // The paper canvas is `overflow-x: auto` (the escape hatch for mail the
      // fit scale could not shrink enough). A scrollable axis BELONGS to the
      // browser: a sideways drag that starts inside the mail is claimed as a
      // scroll of this box, and the WebView then kills the touch sequence —
      // without a touchcancel, so swipe-to-reply was left stranded mid-swipe.
      // It did this even when scrollWidth === clientWidth, i.e. with nothing to
      // scroll at all, which is why the failure looked random and only ever
      // happened on swipes that began on the body of a message.
      //
      // So the axis is reserved only while it is really needed.
      const box = ref.current;
      if (box) {
        const overflowing = box.scrollWidth - box.clientWidth > 1;
        box.style.touchAction = overflowing ? "" : "pan-y";
      }
    };
    measure();

    // DELIBERATELY NOT a ResizeObserver on the bubble. The bubble is
    // content-sized (max-w-[min(85%,34rem)]), so zooming the mail changes the
    // bubble's own width — an observer on it would see that change, re-measure
    // (which resets the zoom to 1 and grows the bubble back), re-apply, and spin
    // at 100% CPU forever. The available width only really changes when the
    // VIEWPORT does, so that is what we listen to.
    const onResize = () => measure();
    window.addEventListener("resize", onResize);
    // Images arrive after first layout and can widen the natural size; each one
    // fires load exactly once, so this settles on its own.
    const box = ref.current;
    box?.addEventListener("load", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      box?.removeEventListener("load", onResize, true);
    };
  }, [displayHtml, paper]);

  // Repeat the toolbar at the foot only for tall bodies — so you don't have to
  // scroll back up to switch views — while short mail isn't double-barred.
  // Measured live with a ResizeObserver, since images load late and grow it.
  //
  // LATCHED ON, never off. Hiding the images (or switching to the reader view)
  // is exactly what shrinks a mail below the threshold, so the bar would answer
  // a tap by deleting itself — and the control you just used is the one you are
  // most likely to want back. Once this message has earned a foot bar it keeps
  // it for as long as it is on screen.
  const [tall, setTall] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasControls) {
      setTall(false);
      return;
    }
    const measure = () => setTall((was) => was || el.scrollHeight > 320);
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
    />
  ) : null;

  // ── Collapsed, the whole mail is one target ────────────────────────────────
  //
  // A designed email in a bubble is shrunk to fit (see the fit pass below), so
  // its own links land somewhere between tiny and unhittable — and a tap that
  // follows one is almost never what was meant at that size. Collapsed, every
  // tap does the one useful thing instead: it opens the mail at full size,
  // where the links are real targets and work normally.
  //
  // preventDefault is what stops the link: the app's delegated handler
  // (in-app-links) checks defaultPrevented first, by design.
  const [tapOrigin, setTapOrigin] = useState<{ x: number; y: number } | null>(null);
  // A zoom the opening pinch had already reached — handed to the full view so
  // the gesture is not interrupted by the thing it asked for.
  const [openScale, setOpenScale] = useState<number | null>(null);
  const pinch = useRef<{ distance: number } | null>(null);
  const openSource = (e: React.MouseEvent) => {
    // Only the fitted "paper" view. The clean reader projection is already laid
    // out at full size, so its links are real targets — swallowing them there
    // would make them unfollowable for no gain.
    if (!tapToExpand) return;
    // A tap that ends a text selection is not a tap on the mail.
    if (!window.getSelection()?.isCollapsed) return;
    e.preventDefault();
    e.stopPropagation();
    setTapOrigin({ x: e.clientX, y: e.clientY });
    setSourceOpen(true);
  };

  // Pinching a mail in the bubble means the same thing as tapping it: show me
  // this properly. Collapsed, it is scaled to fit a bubble and has no zoom to
  // give — so the gesture opens the full view, from the point between the
  // fingers, and the view starts at the zoom the pinch had reached rather than
  // snapping back to fit.
  const onTouchStart = (e: React.TouchEvent) => {
    if (!tapToExpand || e.touches.length !== 2) return;
    pinch.current = {
      distance: Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      ),
    };
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const p = pinch.current;
    if (!p || e.touches.length !== 2 || p.distance <= 0) return;
    const now = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY,
    );
    // A little slack, so resting two fingers on a message is not a command.
    const factor = now / p.distance;
    if (factor < 1.15) return;
    pinch.current = null;
    setTapOrigin({
      x: (e.touches[0].clientX + e.touches[1].clientX) / 2,
      y: (e.touches[0].clientY + e.touches[1].clientY) / 2,
    });
    setOpenScale(Math.min(3, factor));
    setSourceOpen(true);
  };

  const onTouchEnd = () => {
    pinch.current = null;
  };

  return (
    <>
      {controls && <div className="mb-1.5">{controls}</div>}
      {/* Two elements on purpose: the outer one is the paper canvas, which keeps
          the bubble's own width, and the inner one carries the mail and the fit
          scale. Measuring the inner against the outer is what lets the email be
          shrunk without the canvas (or the bubble) moving underneath it. */}
      <div
        ref={ref}
        className={className ?? `email-html text-[1rem] leading-relaxed${paper ? " email-paper" : ""}`}
        style={tapToExpand ? { cursor: "zoom-in", ...style } : style}
        dir="auto"
        onClick={tapToExpand ? openSource : undefined}
        onTouchStart={tapToExpand ? onTouchStart : undefined}
        onTouchMove={tapToExpand ? onTouchMove : undefined}
        onTouchEnd={tapToExpand ? onTouchEnd : undefined}
        // Announced, but not a <button>: the mail inside is a document, and
        // wrapping a document in a button is a worse lie than this is.
        role={tapToExpand ? "button" : undefined}
        tabIndex={tapToExpand ? 0 : undefined}
        aria-label={tapToExpand ? t("chat.expand") : undefined}
        onKeyDown={
          tapToExpand
            ? (e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setTapOrigin({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
                setSourceOpen(true);
              }
            : undefined
        }
      >
        <div ref={fitRef} className="email-fit" dangerouslySetInnerHTML={{ __html: displayHtml }} />
      </div>
      {controls && tall && (
        <div className="mt-1.5 pt-1.5" style={{ borderTop: "1px solid var(--border)" }}>
          {controls}
        </div>
      )}
      {/* openScale is read once, when the view mounts. */}
      {sourceOpen && (messageId || loadSource) && (
        <EmailSourceView
          messageId={messageId}
          load={loadSource}
          origin={tapOrigin}
          title={subject}
          mailbox={mailbox}
          imapUid={imapUid}
          initialScale={openScale}
          onClose={() => {
            setSourceOpen(false);
            // A zoom belongs to the gesture that asked for it; leaving it set
            // would re-open the next plain tap at the last pinch's scale.
            setOpenScale(null);
          }}
        />
      )}
    </>
  );
}
