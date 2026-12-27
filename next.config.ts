import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // Screens that became the one question deck. Temporary, so no browser remembers them for good.
  async redirects() {
    return [{ source: "/review/xray", destination: "/review/questions", permanent: false }];
  },
  // pdf.js loads its worker and fonts from its own folder, so it is not bundled.
  serverExternalPackages: ["pdfjs-dist"],
  experimental: {
    serverActions: {
      // Next rejects Server Action bodies over 1 MB by default, before our code runs. Resume uploads may be up to
      // MAX_RESUME_BYTES (5 MB, src/lib/storage.ts) plus multipart overhead, so keep this above that.
      bodySizeLimit: "6mb",
    },
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
