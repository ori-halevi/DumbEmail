// User-selectable chat wallpapers (Telegram/Viber-style). Each wallpaper is a
// `--wallpaper` / `--wallpaper-size` pair defined in globals.css under
// `[data-wallpaper="<key>"]`, layered over the active theme's `--chat-bg`. The
// patterns are CSS-only and theme-adaptive (built on color-mix of --fg/--accent)
// so they read well on every theme. The DEFAULT is "classic" — the faint dotted
// texture the app has always shipped. Selection is applied to <html
// data-wallpaper> exactly like the colour theme (see PrefsProvider + boot script).

export type WallpaperKey =
  | "classic"
  | "none"
  | "glow"
  | "grid"
  | "diagonal"
  | "bubbles";

export const DEFAULT_WALLPAPER: WallpaperKey = "glow";

export type WallpaperMeta = {
  key: WallpaperKey;
  // i18n label key: `wallpaper.<key>` (see dictionaries).
};

// Order shown in the picker — the default (glow) first, then classic / plain.
export const WALLPAPERS: WallpaperMeta[] = [
  { key: "glow" },
  { key: "classic" },
  { key: "none" },
  { key: "grid" },
  { key: "diagonal" },
  { key: "bubbles" },
];

export function isWallpaperKey(v: unknown): v is WallpaperKey {
  return typeof v === "string" && WALLPAPERS.some((w) => w.key === v);
}
