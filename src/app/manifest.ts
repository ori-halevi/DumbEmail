import type { MetadataRoute } from "next";

// Web App Manifest — makes DumbEmail installable as an app (rich install prompt,
// own icon, standalone window). Next auto-injects the <link rel="manifest">.
export default function manifest(): MetadataRoute.Manifest {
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
  };
}
