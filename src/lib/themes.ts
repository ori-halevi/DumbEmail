// User-selectable color themes. Each theme is a full set of CSS custom
// properties defined in globals.css under `[data-theme="<key>"]`; here we keep
// only the metadata the picker needs (label + a 3-colour swatch for the
// preview) plus the mobile browser-chrome colour. The default is a *coloured*
// dark — deep indigo, not pure black — so the app feels alive out of the box.

export type ThemeKey = "midnight" | "forest" | "plum" | "light";

export const DEFAULT_THEME: ThemeKey = "midnight";

export type ThemeMeta = {
  key: ThemeKey;
  label: string; // Hebrew name shown in the picker
  // A tiny preview: background, an outgoing bubble, the accent.
  swatch: { bg: string; bubble: string; accent: string };
  // <meta name="theme-color"> — colours the mobile browser top bar.
  themeColor: string;
};

export const THEMES: ThemeMeta[] = [
  {
    key: "midnight",
    label: "כחול לילה",
    swatch: { bg: "#151b30", bubble: "#3a5a9c", accent: "#5b78f0" },
    themeColor: "#232c47",
  },
  {
    key: "forest",
    label: "ירוק יער",
    swatch: { bg: "#102521", bubble: "#1f6b56", accent: "#2bb673" },
    themeColor: "#1c3d35",
  },
  {
    key: "plum",
    label: "סגול שזיף",
    swatch: { bg: "#1d1530", bubble: "#5d3f93", accent: "#b07ff0" },
    themeColor: "#31244f",
  },
  {
    key: "light",
    label: "בהיר",
    swatch: { bg: "#efeae2", bubble: "#d9fdd3", accent: "#00a884" },
    themeColor: "#f0f2f5",
  },
];

export const THEME_STORAGE_KEY = "theme";

export function isThemeKey(v: unknown): v is ThemeKey {
  return typeof v === "string" && THEMES.some((t) => t.key === v);
}
