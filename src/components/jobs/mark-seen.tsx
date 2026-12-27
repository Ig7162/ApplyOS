"use client";

import { useEffect } from "react";
import { markMatchesSeenAction } from "@/app/jobs/actions";

/** Records that these matches have been on screen. */
export function MarkSeen({ ids }: { ids: string[] }) {
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    // A failure only means the NEW badge shows once more.
    markMatchesSeenAction(key.split(",")).catch((err: unknown) => console.warn("could not mark matches seen", err));
  }, [key]);
  return null;
}
