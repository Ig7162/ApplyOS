"use client";

import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { ProgressBar } from "@/components/ui/progress-bar";
import { FIELD_KINDS, scheduleReveal } from "@/domain/run-view";
import { useRunSteps } from "./run-steps";

const MAX_EMPTY = 40;

/** Fields turn green one after another as their steps arrive. Labels only: values never reach this component. */
export function RunTheater() {
  const { steps } = useRunSteps();
  // What was already there when the page loaded is shown at once.
  const [revealed, setRevealed] = useState<ReadonlySet<number>>(() => new Set(steps.map((s) => s.seq)));
  const queue = useRef({ busyUntil: 0, scheduled: new Set<number>(), timers: new Set<ReturnType<typeof setTimeout>>() });

  useEffect(() => {
    const q = queue.current;
    const fresh = steps.map((s) => s.seq).filter((seq) => !q.scheduled.has(seq) && !revealed.has(seq));
    if (fresh.length === 0) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const plan = scheduleReveal(fresh, performance.now(), q.busyUntil, reduced ? { stepMs: 0 } : {});
    q.busyUntil = plan.busyUntil;
    for (const { key, delayMs } of plan.delays) {
      q.scheduled.add(key);
      const timer = setTimeout(() => {
        q.timers.delete(timer);
        setRevealed((before) => new Set(before).add(key));
      }, delayMs);
      q.timers.add(timer);
    }
  }, [steps, revealed]);

  useEffect(() => {
    const q = queue.current;
    return () => {
      q.timers.forEach(clearTimeout);
      q.timers.clear();
      q.scheduled.clear();
      q.busyUntil = 0;
    };
  }, []);

  const fields = steps.filter((s) => FIELD_KINDS.has(s.kind));
  const counts = steps.findLast((s) => s.counts)?.counts ?? null;
  const done = fields.filter((f) => revealed.has(f.seq)).length;
  const needsYou = counts?.needsYou ?? 0;
  const total = Math.max(counts?.total ?? 0, fields.length + needsYou);
  const empty = Math.min(MAX_EMPTY, Math.max(0, total - fields.length - needsYou));
  const page = steps.findLast((s) => s.kind === "PAGE" && revealed.has(s.seq))?.label;

  if (steps.length === 0) {
    return <EmptyState title="Nothing to show yet.">Fields appear here as the run fills them.</EmptyState>;
  }

  return (
    <section aria-label="Run theater" className={`${cardClass} flex flex-col gap-4`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{page ?? "Filling the form"}</h2>
        <p role="status" className="text-sm text-muted">
          {done} {done === 1 ? "field" : "fields"} filled{needsYou > 0 ? ` · ${needsYou} need you` : ""}
        </p>
      </div>
      <ProgressBar label="Form progress" value={total === 0 ? 0 : (done / total) * 100} />
      <ul className="grid gap-2 sm:grid-cols-2">
        {fields.map((f) => {
          const on = revealed.has(f.seq);
          return (
            <li
              key={f.seq}
              className={`flex min-h-12 items-center gap-2 rounded-[10px] border px-3 py-2 text-sm transition-colors duration-500 motion-reduce:transition-none ${on ? "border-bright bg-teal-badge text-teal-badge-ink motion-safe:animate-[step-in_400ms_ease-out]" : "border-line text-muted"}`}
            >
              <span aria-hidden className="w-4 shrink-0 text-center font-semibold">{on ? "✓" : "…"}</span>
              <span className="min-w-0 flex-1 break-words">{f.label ?? "Field"}</span>
              <span className="sr-only">{on ? "filled" : "filling"}</span>
              {f.kind === "AI_ANSWERED" && on ? <Badge variant="submitted">AI</Badge> : null}
            </li>
          );
        })}
        {Array.from({ length: needsYou }, (_, i) => (
          <li key={`need-${i}`} className="flex min-h-12 items-center rounded-[10px] bg-warn px-3 text-sm text-warn-ink">Needs you</li>
        ))}
        {Array.from({ length: empty }, (_, i) => (
          <li key={`empty-${i}`} aria-hidden className="min-h-12 rounded-[10px] border border-dashed border-line-strong" />
        ))}
      </ul>
    </section>
  );
}
