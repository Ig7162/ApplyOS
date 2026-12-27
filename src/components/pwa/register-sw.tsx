"use client";

import { useEffect } from "react";

export const SERVICE_WORKER_URL = "/sw.js";

/** Registers the push service worker where the browser allows one (secure contexts only). */
export function RegisterServiceWorker() {
  useEffect(() => {
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: "/", updateViaCache: "none" }).catch((e: unknown) => {
      console.warn("service worker registration failed", e);
    });
  }, []);
  return null;
}
