"use client";

import { useEffect, useRef } from "react";

// A flourish that plays over the chat list when a sync settles. Two moods:
//  • "rain"    — new mail actually arrived: envelopes pour down and heap up on a
//                frosted-glass shelf, intensity scaled to how many landed.
//  • "shimmer" — a manual refresh found nothing new: a single quiet light-sweep,
//                so the tap is acknowledged without a fuss.
// It's a pure overlay: pointer-events-none and a non-scrolling sibling of the
// list, so the rows keep scrolling underneath while the heap stays put. Honors
// prefers-reduced-motion and a hidden tab by skipping straight to onDone — the
// status pill remains the real, faithful signal.
export type Burst = { id: number; kind: "rain" | "shimmer"; count: number };

// Most envelopes we'll ever drop at once. The status pill carries the exact
// number ("נוספו N הודעות"); past a heap this size more letters add nothing.
const CAP = 14;

// How much of the list the frosted shelf (and the heap resting on it) may cover,
// as a fraction of its height. Kept LOW on purpose: the flourish is a garnish over
// the user's chats, not a curtain across them — at ~half the screen it hid the rows
// people came to read, gradient or no gradient. Both the glass and the pile's
// ceiling use this, so they always agree.
const SHELF = 0.3;

export function SyncBurst({ burst, onDone }: { burst: Burst | null; onDone: () => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glassRef = useRef<HTMLDivElement>(null);
  // Keep the latest onDone reachable without making it an effect dependency
  // (which would restart a running animation).
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  });

  useEffect(() => {
    if (!burst) return;
    const wrap = wrapRef.current;
    const canvas = canvasRef.current;
    if (!wrap || !canvas) return;

    let cancelled = false;
    let raf = 0;
    const finish = () => {
      if (!cancelled) doneRef.current();
    };

    // Skip the show (but still resolve) when motion is unwelcome or unseen.
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce || document.visibilityState !== "visible") {
      finish();
      return;
    }

    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx || w < 40 || h < 40) {
      finish();
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.scale(dpr, dpr);

    // Match the active theme: envelope paper + accent flap pulled live from CSS.
    const cs = getComputedStyle(wrap);
    const paper = cs.getPropertyValue("--chat-panel").trim() || "#ffffff";
    const accent = cs.getPropertyValue("--accent").trim() || "#3b82f6";

    let start = 0;
    let prev = 0;

    if (burst.kind === "shimmer") {
      const DUR = 850;
      const bandW = w * 0.55;
      const step = (ts: number) => {
        if (cancelled) return;
        if (!start) start = ts;
        const p = Math.min(1, (ts - start) / DUR);
        ctx.clearRect(0, 0, w, h);
        const cx = -bandW + p * (w + 2 * bandW);
        const a = Math.sin(p * Math.PI) * 0.14; // fade in, then out
        const g = ctx.createLinearGradient(cx - bandW / 2, 0, cx + bandW / 2, 0);
        g.addColorStop(0, "rgba(255,255,255,0)");
        g.addColorStop(0.5, `rgba(255,255,255,${a})`);
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
        if (p >= 1) {
          ctx.clearRect(0, 0, w, h);
          finish();
          return;
        }
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    } else {
      const N = Math.max(1, Math.min(CAP, burst.count));
      const EW = 30;
      const EH = 21;
      const floorY = h - 8; // the shelf the heap rests on
      const bins = Math.max(5, Math.floor(w / (EW * 0.8)));
      const binTop = new Array<number>(bins).fill(floorY); // current heap top per column
      const heapCap = floorY - h * SHELF; // the pile stops at the shelf's top edge

      interface P {
        x: number;
        y: number;
        vx: number;
        vy: number;
        rot: number;
        vr: number;
        born: number;
        landed: boolean;
      }
      const ps: P[] = Array.from({ length: N }, (_, i) => ({
        x: EW + Math.random() * Math.max(1, w - 2 * EW),
        y: -EH - Math.random() * 30,
        vx: (Math.random() - 0.5) * 0.04,
        vy: 0.05 + Math.random() * 0.04,
        rot: (Math.random() - 0.5) * 0.6,
        vr: (Math.random() - 0.5) * 0.004,
        born: i * 75, // staggered release — a downpour, not a dump
        landed: false,
      }));

      const HOLD = 700;
      const FADE = 480;
      let allLandedAt = 0;

      const step = (ts: number) => {
        if (cancelled) return;
        if (!start) {
          start = ts;
          prev = ts;
        }
        const dt = Math.min(40, ts - prev); // clamp so a stutter can't teleport letters
        prev = ts;
        const elapsed = ts - start;

        ctx.clearRect(0, 0, w, h);

        let allLanded = true;
        for (const p of ps) {
          if (elapsed < p.born) {
            allLanded = false;
            continue;
          }
          if (!p.landed) {
            p.vy += 0.00018 * dt; // gravity
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.rot += p.vr * dt;
            if (p.x < EW / 2) {
              p.x = EW / 2;
              p.vx = Math.abs(p.vx);
            } else if (p.x > w - EW / 2) {
              p.x = w - EW / 2;
              p.vx = -Math.abs(p.vx);
            }
            const bin = Math.max(0, Math.min(bins - 1, Math.floor((p.x / w) * bins)));
            const rest = binTop[bin] - EH;
            if (p.y >= rest) {
              p.y = rest;
              p.landed = true;
              p.vx = 0;
              p.vy = 0;
              p.rot = (Math.random() - 0.5) * 0.35; // settle with a slight tilt
              binTop[bin] = Math.max(heapCap, binTop[bin] - EH * 0.5);
            } else {
              allLanded = false;
            }
          }
          drawEnvelope(ctx, p.x, p.y, EW, EH, p.rot, paper, accent);
        }

        if (allLanded && !allLandedAt) allLandedAt = ts;
        let alpha = 1;
        if (allLandedAt) {
          const after = ts - allLandedAt;
          if (after > HOLD) alpha = Math.max(0, 1 - (after - HOLD) / FADE);
        }
        canvas.style.opacity = String(alpha);
        const glass = glassRef.current;
        if (glass) glass.style.opacity = String(0.85 * Math.min(1, elapsed / 220) * alpha);

        if (allLandedAt && alpha <= 0) {
          ctx.clearRect(0, 0, w, h);
          finish();
          return;
        }
        raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    }

    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      canvas.style.opacity = "1";
      if (glassRef.current) glassRef.current.style.opacity = "0";
    };
  }, [burst]);

  if (!burst) return null;

  return (
    <div ref={wrapRef} className="pointer-events-none absolute inset-0 overflow-hidden">
      {burst.kind === "rain" && (
        <div
          ref={glassRef}
          className="absolute inset-x-0 bottom-0"
          style={{
            height: `${SHELF * 100}%`,
            opacity: 0,
            backdropFilter: "blur(2px)",
            WebkitBackdropFilter: "blur(2px)",
            background: "linear-gradient(to top, var(--chat-header), transparent)",
            maskImage: "linear-gradient(to top, #000 55%, transparent)",
            WebkitMaskImage: "linear-gradient(to top, #000 55%, transparent)",
          }}
        />
      )}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
    </div>
  );
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawEnvelope(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  rot: number,
  paper: string,
  accent: string,
): void {
  const x = -w / 2;
  const y = -h / 2;
  const r = 4;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);

  // Body with a soft drop shadow so the heap reads as a real pile.
  ctx.shadowColor = "rgba(0,0,0,0.18)";
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = paper;
  ctx.fill();
  ctx.shadowColor = "transparent";
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // Accent flap — the triangular fold that makes it read as an envelope.
  ctx.beginPath();
  ctx.moveTo(x, y + 1);
  ctx.lineTo(0, y + h * 0.52);
  ctx.lineTo(x + w, y + 1);
  ctx.closePath();
  ctx.globalAlpha = 0.9;
  ctx.fillStyle = accent;
  ctx.fill();
  ctx.globalAlpha = 1;

  // Hairline outline to lift it off the paper behind.
  roundRect(ctx, x, y, w, h, r);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(0,0,0,0.10)";
  ctx.stroke();
  ctx.restore();
}
