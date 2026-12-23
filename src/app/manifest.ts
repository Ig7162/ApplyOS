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
    background_color: "#0a0a0a",
    theme_color: "#0a0a0a",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
