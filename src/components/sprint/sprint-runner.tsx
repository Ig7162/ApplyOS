"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { buttonClass } from "@/components/ui/button";
import { SPRINT_MINUTES, sprintProgress, type SprintLive, type SprintStep } from "@/domain/sprint";
import { readPlan, savePlan, useSprintPlan } from "./sprint-store";

const plural = (n: number) => `${n} ${n === 1 ? "step" : "steps"}`;

/** `fresh` is what would be chosen now; the plan under way keeps its own order. `start` = the button was just pressed. */
export function SprintRunner({ fresh, live, start }: { fresh: SprintStep[]; live: SprintLive; start: boolean }) {
  const router = useRouter();
  const plan = useSprintPlan();
  const started = useRef(false);
  const begin = () => savePlan({ at: Date.now(), steps: fresh, passed: [] });

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Read from storage itself: while hydrating, `plan` is still the server's empty one.
    if (start || !readPlan()) savePlan({ at: Date.now(), steps: fresh, passed: [] });
    if (start) router.replace("/review/sprint");
  }, [start, fresh, router]);

  const progress = plan ? sprintProgress(plan.steps, live, plan.passed) : null;
  // A finished step counts as passed too, so the strip on the other screens names the right one.
  const behind = plan && progress ? progress.finished.filter((id) => !plan.passed.includes(id)).join("|") : "";
  useEffect(() => {
    if (plan && behind) savePlan({ ...plan, passed: [...plan.passed, ...behind.split("|")] });
  }, [plan, behind]);

  if (!plan || !progress) return <p role="status" className="text-sm text-muted">Choosing…</p>;

  const step = progress.current === null ? null : plan.steps[progress.current]!;
  if (!step) {
    const another = fresh.some((s) => !plan.steps.some((p) => p.id === s.id));
    return (
      <section className="flex flex-col items-center gap-3 rounded-xl border border-line bg-card px-4 py-8 text-center">
        <h2 className="text-lg font-semibold">{plan.steps.length === 0 ? "Nothing quick to do" : "That's your 10 minutes"}</h2>
        {plan.steps.length > 0 ? (
          <p role="status" className="text-sm text-muted">
            {plural(progress.done)} done{progress.left > 0 ? `, ${progress.left} left for later` : ""}.
          </p>
        ) : null}
        <Link href="/review" onClick={() => savePlan(null)} className={buttonClass("primary")}>Back to Today</Link>
        {another ? <button type="button" onClick={begin} className={buttonClass("ghost")}>Do some more</button> : null}
      </section>
    );
  }

  const later = plan.steps.slice(progress.current! + 1).filter((s) => !plan.passed.includes(s.id));
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        Step {progress.current! + 1} of {plan.steps.length} · about {Math.min(SPRINT_MINUTES, plan.steps.reduce((n, s) => n + s.minutes, 0))} minutes in all
      </p>
      <section aria-labelledby="step-title" className="flex flex-col gap-3 rounded-xl border border-line bg-card p-4">
        <div>
          <h2 id="step-title" className="break-words text-lg font-semibold">{step.title}</h2>
          <p className="break-words text-sm text-muted">{step.detail}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={step.href} className={buttonClass("primary", "max-sm:flex-1")}>Open</Link>
          <button type="button" className={buttonClass("ghost")} onClick={() => savePlan({ ...plan, passed: [...plan.passed, step.id] })}>Skip</button>
        </div>
      </section>
      {later.length > 0 ? (
        <ol aria-label="After this" className="flex flex-col gap-1 text-sm text-muted">
          {later.map((s) => <li key={s.id} className="break-words">{s.title}</li>)}
        </ol>
      ) : null}
    </div>
  );
}
