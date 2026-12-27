"use client";

import { useEffect, useRef } from "react";
import type { TailorStatus } from "@/lib/tailor-status";

/** Polls the owner-scoped status endpoint every `intervalMs` while it is not null. */
export function useTailorStatus(applicationId: string, intervalMs: number | null, bullets: string[], onStatus: (status: TailorStatus) => void): void {
  const handler = useRef(onStatus);
  useEffect(() => {
    handler.current = onStatus;
  });
  const at = bullets.join(",");

  useEffect(() => {
    if (intervalMs === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const params = new URLSearchParams({ applicationId });
    for (const key of at ? at.split(",") : []) params.append("at", key);
    const poll = async () => {
      try {
        const res = await fetch(`/api/tailored-resumes/status?${params}`, { cache: "no-store" });
        // A signed-out session answers with the login page, not JSON.
        if (res.ok && res.headers.get("content-type")?.includes("application/json")) {
          const body = (await res.json()) as TailorStatus;
          if (!stopped) handler.current(body);
        }
      } catch {
        // Offline for a moment: the next tick tries again.
      }
      if (!stopped) timer = setTimeout(poll, intervalMs);
    };
    timer = setTimeout(poll, intervalMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [applicationId, intervalMs, at]);
}
