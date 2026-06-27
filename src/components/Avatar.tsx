"use client";

import { useEffect, useRef, useState } from "react";
import { avatarGradient, initials } from "@/lib/utils";
import { getClientAvatar, putClientAvatar } from "@/lib/client/avatar-cache";

// Addresses we've already learned have no photo this session — so re-mounting a
// contact row (scrolling, tab switches) never re-probes a known miss. The OPFS
// cache also remembers misses across sessions; this saves even the OPFS round-trip.
const noPhoto = new Set<string>();
// Resolved photos, kept as object-URLs per session so a re-mounted row paints
// instantly instead of re-fetching a known hit.
const photoUrls = new Map<string, string>();

export function Avatar({
  name,
  color,
  email,
  size = 48,
}: {
  name: string;
  /** Legacy solid fallback; only used when there's no seed to gradient from. */
  color: string;
  /** When given, we try to overlay the contact's real photo (Gravatar/Libravatar/
   *  BIMI/Brandfetch/favicon, resolved server-side); on miss we keep the
   *  generated avatar below. */
  email?: string;
  size?: number;
}) {
  const key = email?.trim().toLowerCase() ?? "";
  const seed = key || name;
  // Probing via fetch() rather than pointing an <img> straight at /api/avatar
  // keeps the console clean: most contacts are ordinary people with no photo, so
  // the endpoint 404s for them, and a failed <img> load is logged by the browser
  // itself (un-suppressable). A fetch 404 is silent — we just keep the monogram.
  const wantPhoto = key.includes("@") && !noPhoto.has(key);
  const [src, setSrc] = useState<string | null>(() => photoUrls.get(key) ?? null);
  const [loaded, setLoaded] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!wantPhoto || photoUrls.has(key)) return;
    const node = ref.current;
    if (!node) return;
    let cancelled = false;

    const probe = async () => {
      try {
        // 1. Browser cache first (OPFS). Personal photos live ONLY here — the
        // server keeps no address-keyed data — so a hit means zero network.
        const cached = await getClientAvatar(key);
        if (cancelled) return;
        if (cached === "miss") {
          noPhoto.add(key);
          return;
        }
        if (cached) {
          photoUrls.set(key, cached);
          setSrc(cached);
          return;
        }

        // 2. Miss → resolve through the proxy (which fetches server-side, so our
        // browser never contacts Gravatar/the sender's domain) and cache the
        // outcome — bytes or a negative — in OPFS for next time.
        const res = await fetch(`/api/avatar?email=${encodeURIComponent(key)}`);
        if (!res.ok) {
          noPhoto.add(key); // clean miss — fall back to the gradient monogram
          void putClientAvatar(key, "none", null, null);
          return;
        }
        const blob = await res.blob();
        const bytes = new Uint8Array(await blob.arrayBuffer());
        const source = res.headers.get("X-Avatar-Source") || "gravatar";
        void putClientAvatar(key, source, blob.type || null, bytes);
        const url = URL.createObjectURL(blob);
        photoUrls.set(key, url);
        if (!cancelled) setSrc(url);
      } catch {
        // Network/transient error: don't poison the session cache, just stay on
        // the monogram for now (we retry on the next mount).
      }
    };

    // Lazy, like the old loading="lazy": only probe once the row nears the
    // viewport, so a long contact list doesn't fire a burst of misses at once.
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          void probe();
        }
      },
      { rootMargin: "200px" },
    );
    io.observe(node);
    return () => {
      cancelled = true;
      io.disconnect();
    };
  }, [key, wantPhoto]);

  return (
    <div
      ref={ref}
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white"
      style={{
        width: size,
        height: size,
        // A generated gradient + monogram is the deterministic last resort when
        // no real photo exists — far nicer than a flat initials circle.
        background: seed ? avatarGradient(seed) : color,
        fontSize: size * 0.38,
      }}
      aria-hidden
    >
      {initials(name)}
      {src && (
        // Overlays the monogram; once it loads it covers it. src is a blob URL we
        // only set after a successful fetch, so the <img> never 404s.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          width={size}
          height={size}
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover transition-opacity duration-200"
          style={{ opacity: loaded ? 1 : 0 }}
          onLoad={() => setLoaded(true)}
        />
      )}
    </div>
  );
}
