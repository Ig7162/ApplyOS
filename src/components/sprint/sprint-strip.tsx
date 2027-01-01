"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { savePlan, useSprintPlan } from "./sprint-store";

/** One thin line on the screens a step opens: where you are, and the way to the next one. */
export function SprintStrip() {
  const pathname = usePathname();
  const plan = useSprintPlan();
  if (!plan || pathname === "/review/sprint") return null;
  const at = plan.steps.findIndex((s) => !plan.passed.includes(s.id));
  if (at < 0) return null;
  return (
    <div role="region" aria-label="10 minutes" className="flex items-center gap-2 border-b border-line bg-inset px-4 text-sm">
      <p className="min-w-0 flex-1 truncate text-muted">10 minutes · step {at + 1} of {plan.steps.length}</p>
      <Link
        href="/review/sprint"
        onClick={() => savePlan({ ...plan, passed: [...plan.passed, plan.steps[at]!.id] })}
        className="inline-flex min-h-11 items-center px-2 font-medium text-link"
      >
        Next ›
      </Link>
      <button type="button" onClick={() => savePlan(null)} className="inline-flex min-h-11 items-center px-2 text-muted md:mr-12">Stop</button>
    </div>
  );
}
