"use client";

import { useEffect } from "react";
import { notePresenceAction } from "@/app/applications/presence-action";

const PING_MS = 10_000;
/** A page nobody has touched for this long no longer counts as someone being there. */
const IDLE_MS = 60_000;

/** Says "I'm looking" while this page is visible and in use, so a waiting run keeps its browser open. */
export function Presence({ applicationId }: { applicationId: string }) {
  useEffect(() => {
    let touched = Date.now();
    const touch = () => { touched = Date.now(); };
    const ping = () => {
      if (document.visibilityState === "visible" && Date.now() - touched < IDLE_MS) void notePresenceAction(applicationId).catch(() => {});
    };
    const events = ["pointerdown", "keydown", "scroll", "touchstart"] as const;
    for (const e of events) window.addEventListener(e, touch, { passive: true });
    ping();
    const timer = setInterval(ping, PING_MS);
    return () => {
      clearInterval(timer);
      for (const e of events) window.removeEventListener(e, touch);
    };
  }, [applicationId]);
  return null;
}
