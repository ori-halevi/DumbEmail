import type { MetadataRoute } from "next";

// The Web Share Target spec isn't in Next's Manifest type yet — extend it so the
// OS "Share → DumbEmail" entry (files + text) is declared without a cast hole.
type ShareTargetManifest = MetadataRoute.Manifest & {
  share_target?: {
    action: string;
    method: "POST";
    enctype: "multipart/form-data";
    params: {
      title?: string;
      text?: string;
      url?: string;
      files?: { name: string; accept: string[] }[];
    };
  };
};

// Web App Manifest — makes DumbEmail installable as an app (rich install prompt,
// own icon, standalone window). Next auto-injects the <link rel="manifest">.
export default function manifest(): ShareTargetManifest {
  return {
    name: "DumbEmail",
    short_name: "DumbEmail",
    description: "המייל שלך כמו צ׳אט — שיחות לפי איש קשר.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#151b30",
    theme_color: "#232c47",
    orientation: "portrait",
    icons: [
      { src: "/icons/icon-192.png?v=2", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png?v=2", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-192.png?v=2", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-512.png?v=2", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icon.svg?v=2", sizes: "any", type: "image/svg+xml" },
    ],
    // "Share to DumbEmail" from anywhere on the device. The OS POSTs the shared
    // files/text to the service worker, which stashes them and routes to /share.
    share_target: {
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        title: "title",
        text: "text",
        url: "url",
        files: [{ name: "files", accept: ["*/*"] }],
      },
    },
  };
}
