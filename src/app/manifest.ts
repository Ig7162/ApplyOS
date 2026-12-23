import type { MetadataRoute } from "next";

/** Makes the site installable as a Home Screen app (iOS 16.4+ needs that for Web Push). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "ApplyOS",
    short_name: "ApplyOS",
    description: "Review and finish job applications.",
    start_url: "/review",
    scope: "/",
    display: "standalone",
    // Android/desktop Chrome only: iOS does not implement Web Share Target (see CLAUDE.md).
    share_target: { action: "/share", method: "GET", params: { url: "url", text: "text", title: "title" } },
    background_color: "#f4f8f7",
    theme_color: "#134e4a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
