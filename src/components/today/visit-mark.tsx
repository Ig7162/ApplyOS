"use client";

import { useEffect } from "react";
import { markVisitAction } from "@/app/review/today-actions";

/** Well under the gap that starts a new visit (domain/today.ts). */
const EVERY_MS = 5 * 60_000;

/** Says that Today is on screen, now and while it stays so. */
export function VisitMark() {
  useEffect(() => {
    const mark = () => {
      if (document.visibilityState === "visible") void markVisitAction().catch(() => undefined);
    };
    mark();
    const timer = setInterval(mark, EVERY_MS);
    document.addEventListener("visibilitychange", mark);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", mark);
    };
  }, []);
  return null;
}
