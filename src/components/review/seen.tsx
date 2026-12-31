"use client";

import { useEffect } from "react";
import { markSeenAction } from "@/app/applications/seen-action";

/** Long enough to be a look, not a page passed through. */
const LOOK_MS = 2000;

/** Says that the answers on this page were in front of the user, once the page has been visible for a moment. */
export function MarkSeen({ applicationId, savedAt }: { applicationId: string; savedAt: string }) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") timer = setTimeout(() => void markSeenAction(applicationId, savedAt).catch(() => {}), LOOK_MS);
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", start);
    };
  }, [applicationId, savedAt]);
  return null;
}
