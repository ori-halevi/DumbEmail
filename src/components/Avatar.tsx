"use client";

import { useState } from "react";
import { avatarGradient, initials } from "@/lib/utils";

// Addresses we've already learned have no photo this session — so re-mounting a
// contact row (scrolling, tab switches) never re-probes a known miss. The server
// also negative-caches, but this saves even the request round-trip.
const noPhoto = new Set<string>();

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
  const [failed, setFailed] = useState(false);
  const showPhoto = key.includes("@") && !failed && !noPhoto.has(key);

  return (
    <div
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
      {showPhoto && (
        // Overlays the monogram; if it loads, it covers it. 404 → onError →
        // stays on the generated avatar and we remember the miss for this session.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/avatar?email=${encodeURIComponent(key)}`}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => {
            noPhoto.add(key);
            setFailed(true);
          }}
        />
      )}
    </div>
  );
}
