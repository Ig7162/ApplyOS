/** How the live page shows a run's steps: merging, grouping and animation timing. Pure, client safe. */
import { WAIT_END_KINDS, type RunStepEvent, type StepCounts, type StepKind } from "./run-timeline";

export interface ViewStep {
  attempt: number;
  seq: number;
  /** ISO time. */
  at: string;
  kind: StepKind;
  label: string | null;
  counts: StepCounts | null;
}

export const viewStep = (e: RunStepEvent): ViewStep => ({
  attempt: e.attempt, seq: e.seq, at: e.at, kind: e.kind, label: e.label ?? null, counts: e.counts ?? null,
});

/** The newest attempt's steps, de-duplicated by `seq`, in order. Returns `current` itself when nothing is new. */
export function mergeSteps(current: readonly ViewStep[], incoming: readonly ViewStep[]): readonly ViewStep[] {
  const newest = Math.max(0, ...current.map((s) => s.attempt), ...incoming.map((s) => s.attempt));
  const kept = current.filter((s) => s.attempt === newest);
  const seen = new Set(kept.map((s) => s.seq));
  const added: ViewStep[] = [];
  for (const s of incoming) {
    if (s.attempt !== newest || seen.has(s.seq)) continue;
    seen.add(s.seq);
    added.push(s);
  }
  if (added.length === 0 && kept.length === current.length) return current;
  return [...kept, ...added].sort((a, b) => a.seq - b.seq);
}

export const FIELD_KINDS: ReadonlySet<StepKind> = new Set(["FIELD_FILLED", "AI_ANSWERED", "RESUME_UPLOADED"]);

export type TimelineEntry =
  | { type: "fields"; key: number; offsetMs: number; fields: ViewStep[] }
  | { type: "step"; key: number; offsetMs: number; step: ViewStep; waitedMs: number | null };

/** Consecutive fields become one entry; each wait carries how long it lasted (null while it is still open). */
export function groupTimeline(steps: readonly ViewStep[]): TimelineEntry[] {
  const start = steps[0] ? Date.parse(steps[0].at) : 0;
  const out: TimelineEntry[] = [];
  steps.forEach((step, i) => {
    const offsetMs = Math.max(0, Date.parse(step.at) - start);
    if (FIELD_KINDS.has(step.kind)) {
      const last = out.at(-1);
      if (last?.type === "fields") last.fields.push(step);
      else out.push({ type: "fields", key: step.seq, offsetMs, fields: [step] });
      return;
    }
    let waitedMs: number | null = null;
    if (step.kind === "WAITING_FOR_YOU") {
      const end = steps.slice(i + 1).find((s) => WAIT_END_KINDS.has(s.kind));
      if (end) waitedMs = Math.max(0, Date.parse(end.at) - Date.parse(step.at));
    }
    out.push({ type: "step", key: step.seq, offsetMs, step, waitedMs });
  });
  return out;
}

export function formatDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return `${h} h ${m} min`;
  return m > 0 ? `${m} min ${total % 60} s` : `${total} s`;
}

export interface RevealPlan {
  /** Delay from `now` for each key, in the order given. */
  delays: Array<{ key: number; delayMs: number }>;
  /** When the last scheduled reveal happens; pass it back with the next burst. */
  busyUntil: number;
}

/**
 * Steps arrive in bursts (a page's fields at once): show them one after another, queued behind any burst still playing.
 * A large burst is compressed so it never takes longer than `maxBurstMs`. `stepMs` 0 (reduced motion) shows everything
 * at once.
 */
export function scheduleReveal(
  keys: readonly number[],
  now: number,
  busyUntil: number,
  { stepMs = 150, maxBurstMs = 3000 }: { stepMs?: number; maxBurstMs?: number } = {},
): RevealPlan {
  if (stepMs <= 0 || keys.length === 0) return { delays: keys.map((key) => ({ key, delayMs: 0 })), busyUntil: stepMs <= 0 ? now : busyUntil };
  const gap = Math.min(stepMs, maxBurstMs / keys.length);
  // A backlog never grows without limit: at most one full burst is queued ahead.
  const first = Math.min(Math.max(now, busyUntil + gap), now + maxBurstMs);
  const delays = keys.map((key, i) => ({ key, delayMs: Math.round(first - now + i * gap) }));
  return { delays, busyUntil: first + (keys.length - 1) * gap };
}
