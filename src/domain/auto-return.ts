/**
 * "Comes back by itself": when a PREPARED application may be queued again with no tap. Pure. Returning means a fresh
 * browser that fills the form again from the start, quickly, up to the saved place: a site session cannot be frozen.
 * A run with a Submit press on record never returns (checked where the row is locked, and again by the transition).
 */
import { z } from "zod";
import type { HumanReason } from "./application-transition";

export const MAX_AUTO_RETURNS_PER_DAY = 4;
/** An answer given this recently puts the return just behind fast lane. */
export const RETURN_URGENT_MS = 10 * 60_000;
export const RETURN_PRIORITY = 2;

export const waitingForSchema = z.object({
  v: z.literal(1),
  parkedAt: z.string(),
  /** Required questions left open at the park, by report label. */
  asked: z.array(z.object({ label: z.string(), readyThen: z.boolean() })).max(40),
  /** Questions that were answered when it last came back by itself. */
  returned: z.array(z.string()).max(40),
  /** Came back answered and was asked again: the site did not accept the answer. Never returned for again. */
  refused: z.array(z.string()).max(40),
  /** A wall or block only the user can get past. */
  wall: z.boolean(),
});
export type WaitingFor = z.infer<typeof waitingForSchema>;

export const isWall = (reason: HumanReason | null, blocked: boolean): boolean =>
  blocked || reason === "LOGIN_REQUIRED" || reason === "CAPTCHA" || reason === "WORKDAY_ACCOUNT";

export interface AskedState {
  label: string;
  /** Something would answer it now. */
  ready: boolean;
  /** That something is newer than the park. */
  fresh: boolean;
  /** When the user gave it, where known. */
  at?: Date | null;
}

export type ReturnDecision =
  | { go: true }
  | { go: false; why: "wall" | "closed" | "submit" | "nothing_asked" | "refused" | "open" | "nothing_new" | "limit" };

export function decideReturn(i: {
  waiting: WaitingFor;
  states: readonly AskedState[];
  submitOnRecord: boolean;
  postingClosed: boolean;
  returnsToday: number;
}): ReturnDecision {
  const no = (why: Exclude<ReturnDecision, { go: true }>["why"]): ReturnDecision => ({ go: false, why });
  if (i.submitOnRecord) return no("submit");
  if (i.waiting.wall) return no("wall");
  if (i.postingClosed) return no("closed");
  if (i.waiting.asked.length === 0) return no("nothing_asked");
  if (i.waiting.asked.some((a) => i.waiting.refused.includes(a.label))) return no("refused");
  if (i.waiting.asked.some((a) => !i.states.find((s) => s.label === a.label)?.ready)) return no("open");
  if (!i.states.some((s) => s.fresh)) return no("nothing_new");
  if (i.returnsToday >= MAX_AUTO_RETURNS_PER_DAY) return no("limit");
  return { go: true };
}

export const refusedNote = (label: string): string =>
  `The site did not accept your answer for “${label.length > 80 ? `${label.slice(0, 79)}…` : label}”, so this won't come back by itself.`;

/** The record a park leaves. A label answered at the last return and open again is refused from now on. */
export function nextWaiting(i: {
  previous: WaitingFor | null;
  asked: ReadonlyArray<{ label: string; readyThen: boolean }>;
  wall: boolean;
  now: Date;
}): { waiting: WaitingFor; newlyRefused: string[] } {
  const returned = i.previous?.returned ?? [];
  const newlyRefused = i.asked.map((a) => a.label).filter((l) => returned.includes(l));
  return {
    waiting: {
      v: 1,
      parkedAt: i.now.toISOString(),
      asked: i.asked.slice(0, 40),
      returned: [],
      refused: [...new Set([...(i.previous?.refused ?? []), ...newlyRefused])].slice(-40),
      wall: i.wall,
    },
    newlyRefused,
  };
}
