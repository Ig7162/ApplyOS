"use client";

import Link from "next/link";
import { useActionState } from "react";
import { jobMatchesAction, type JobsFormState } from "@/app/jobs/actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";

export interface FreshMatch {
  id: string;
  title: string;
  /** Company, place and age, already formatted. */
  meta: string;
  score: number;
}

export function FreshMatches({ matches }: { matches: readonly FreshMatch[] }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(jobMatchesAction, {});
  return (
    <aside aria-labelledby="fresh-title" className={`${cardClass} flex flex-col gap-3.5`}>
      <div className="flex items-center justify-between gap-2">
        <h2 id="fresh-title" className="text-[1.0625rem] font-semibold">Fresh matches</h2>
        <Link href="/jobs" className="inline-flex min-h-11 items-center text-sm text-link underline">See all</Link>
      </div>
      {matches.length === 0 ? <p className="text-sm text-muted">No new matches in the last 24 hours.</p> : null}
      <ul className="flex flex-col gap-3.5">
        {matches.map((m) => (
          <li key={m.id} className="flex items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-[3px] border-bright text-[0.8125rem] font-semibold text-teal-badge-ink dark:text-ink">
              <span className="sr-only">Fit score </span>
              {m.score}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-medium">{m.title}</p>
              <p className="text-[0.8125rem] text-muted">{m.meta}</p>
            </div>
          </li>
        ))}
      </ul>
      {matches.length > 0 ? (
        <form action={action} className="flex flex-col">
          {matches.map((m) => <input key={m.id} type="hidden" name="ids" value={m.id} />)}
          <Button type="submit" name="intent" value="queue" disabled={pending}>
            {pending ? "Queuing…" : matches.length === 1 ? "Queue this job" : `Queue these ${matches.length}`}
          </Button>
        </form>
      ) : null}
      {state.message ? <p role="status" className="text-sm text-muted">{state.message}</p> : null}
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
    </aside>
  );
}
