"use client";

/** The ten minutes under way, kept in this tab only: the steps chosen at the start and the ones passed over. */
import { useSyncExternalStore } from "react";
import { z } from "zod";

const KEY = "applyos.sprint";
/** Longer than this and it is not the same sitting. */
const STALE_MS = 60 * 60_000;
const EVENT = "applyos:sprint";

const stepSchema = z.object({
  id: z.string(), kind: z.enum(["questions", "ready", "closing"]), title: z.string(), detail: z.string(),
  href: z.string().startsWith("/"), minutes: z.number(), refs: z.array(z.string()),
});
const planSchema = z.object({ at: z.number(), steps: z.array(stepSchema), passed: z.array(z.string()) });
export type SprintPlan = z.infer<typeof planSchema>;

const raw = (): string | null => {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
};

export function parsePlan(text: string | null, now = Date.now()): SprintPlan | null {
  if (!text) return null;
  try {
    const plan = planSchema.safeParse(JSON.parse(text));
    return plan.success && now - plan.data.at < STALE_MS ? plan.data : null;
  } catch {
    return null;
  }
}

export function savePlan(plan: SprintPlan | null): void {
  try {
    if (plan) sessionStorage.setItem(KEY, JSON.stringify(plan));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Private browsing: the steps are simply chosen again on the next visit.
  }
  window.dispatchEvent(new Event(EVENT));
}

export const readPlan = (): SprintPlan | null => parsePlan(raw());

const subscribe = (change: () => void) => {
  window.addEventListener(EVENT, change);
  return () => window.removeEventListener(EVENT, change);
};

/** Null on the server and before anything is chosen. */
export function useSprintPlan(): SprintPlan | null {
  return parsePlan(useSyncExternalStore(subscribe, raw, () => null));
}
