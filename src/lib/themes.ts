// User-selectable color themes. Each theme is a full set of CSS custom
// properties defined in globals.css under `[data-theme="<key>"]`; here we keep
// only the metadata the picker needs (label + a 3-colour swatch + a small
// preview palette for the mock-chat cards) plus the mobile browser-chrome
// colour. The default is the clean daytime "light" palette — the most familiar,
// welcoming first impression — but the welcome screen lets you switch instantly.

export type ThemeKey =
  | "midnight"
  | "forest"
  | "plum"
  | "light"
  | "dim"
  | "luxury"
  | "dracula"
  | "cupcake";

export const DEFAULT_THEME: ThemeKey = "light";

// The handful of colours a self-contained mock-chat preview needs, so a card
// can paint a *different* theme than the one currently on <html>. Mirrors the
// CSS custom properties in globals.css for each `[data-theme]`.
export type ThemePreview = {
  bg: string; // chat canvas (--chat-bg)
  header: string; // top bar (--chat-header)
  bubbleOut: string; // my message (--bubble-out)
  bubbleIn: string; // their message (--bubble-in)
  accent: string; // --accent
  fg: string; // text on the canvas / bubbles (--fg)
  muted: string; // secondary text (--muted)
  border: string; // hairlines (--border)
  // Text colour on the outgoing bubble — white on the saturated dark bubbles,
  // dark on the pale-green light one.
  onBubbleOut: string;
};

export type ThemeMeta = {
  key: ThemeKey;
  label: string; // Hebrew name shown in the picker
  // A tiny preview: background, an outgoing bubble, the accent.
  swatch: { bg: string; bubble: string; accent: string };
  // Full small palette for the mock-chat preview card.
  preview: ThemePreview;
  // <meta name="theme-color"> — colours the mobile browser top bar.
  themeColor: string;
};

export const THEMES: ThemeMeta[] = [
  {
    key: "light",
    label: "בהיר",
    swatch: { bg: "#efeae2", bubble: "#d9fdd3", accent: "#00a884" },
    preview: {
      bg: "#efeae2", header: "#f0f2f5", bubbleOut: "#d9fdd3", bubbleIn: "#ffffff",
      accent: "#00a884", fg: "#111b21", muted: "#667781", border: "#e5e9ec",
      onBubbleOut: "#111b21",
    },
    themeColor: "#f0f2f5",
  },
  {
    key: "midnight",
    label: "כחול לילה",
    swatch: { bg: "#151b30", bubble: "#3a5a9c", accent: "#5b78f0" },
    preview: {
      bg: "#151b30", header: "#232c47", bubbleOut: "#3a5a9c", bubbleIn: "#232c47",
      accent: "#5b78f0", fg: "#eaeefb", muted: "#93a0c2", border: "#2e3a59",
      onBubbleOut: "#ffffff",
    },
    themeColor: "#232c47",
  },
  {
    key: "forest",
    label: "ירוק יער",
    swatch: { bg: "#102521", bubble: "#1f6b56", accent: "#2bb673" },
    preview: {
      bg: "#102521", header: "#1c3d35", bubbleOut: "#1f6b56", bubbleIn: "#1c3d35",
      accent: "#2bb673", fg: "#e7f1ec", muted: "#87a89c", border: "#265146",
      onBubbleOut: "#ffffff",
    },
    themeColor: "#1c3d35",
  },
  {
    key: "plum",
    label: "סגול שזיף",
    swatch: { bg: "#1d1530", bubble: "#5d3f93", accent: "#b07ff0" },
    preview: {
      bg: "#1d1530", header: "#31244f", bubbleOut: "#5d3f93", bubbleIn: "#31244f",
      accent: "#b07ff0", fg: "#f0eaf8", muted: "#a79bc4", border: "#3d2f5e",
      onBubbleOut: "#ffffff",
    },
    themeColor: "#31244f",
  },
  {
    key: "dim",
    label: "עמום",
    swatch: { bg: "#2a303c", bubble: "#2f5d4f", accent: "#9fe88d" },
    preview: {
      bg: "#2a303c", header: "#353b48", bubbleOut: "#2f5d4f", bubbleIn: "#353b48",
      accent: "#9fe88d", fg: "#c6cdd8", muted: "#8891a0", border: "#3d4452",
      onBubbleOut: "#eafff2",
    },
    themeColor: "#353b48",
  },
  {
    key: "luxury",
    label: "יוקרה",
    swatch: { bg: "#09090b", bubble: "#2e2a22", accent: "#dca54c" },
    preview: {
      bg: "#09090b", header: "#18171a", bubbleOut: "#2e2a22", bubbleIn: "#18171a",
      accent: "#dca54c", fg: "#eaddc7", muted: "#9a8c70", border: "#2e2d2f",
      onBubbleOut: "#eaddc7",
    },
    themeColor: "#18171a",
  },
  {
    key: "dracula",
    label: "דרקולה",
    swatch: { bg: "#282a36", bubble: "#6272a4", accent: "#ff79c6" },
    preview: {
      bg: "#282a36", header: "#343746", bubbleOut: "#6272a4", bubbleIn: "#343746",
      accent: "#ff79c6", fg: "#f8f8f2", muted: "#6272a4", border: "#44475a",
      onBubbleOut: "#f8f8f2",
    },
    themeColor: "#343746",
  },
  {
    key: "cupcake",
    label: "קאפקייק",
    swatch: { bg: "#faf7f5", bubble: "#c5ebec", accent: "#65c3c8" },
    preview: {
      bg: "#faf7f5", header: "#efeae6", bubbleOut: "#c5ebec", bubbleIn: "#ffffff",
      accent: "#65c3c8", fg: "#291334", muted: "#8b7f88", border: "#e7e2df",
      onBubbleOut: "#0b3739",
    },
    themeColor: "#efeae6",
  },
];

export const THEME_STORAGE_KEY = "theme";

export function isThemeKey(v: unknown): v is ThemeKey {
  return typeof v === "string" && THEMES.some((t) => t.key === v);
}
