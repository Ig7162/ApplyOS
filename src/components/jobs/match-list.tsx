"use client";

import { useActionState, useState } from "react";
import { jobMatchesAction, type JobsFormState } from "@/app/jobs/actions";
import { KnownLink } from "@/components/network/known-link";
import type { FitReason } from "@/domain/job-match";

export interface MatchItem {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  meta: string;
  /** Contacts the user has at this company. */
  known: number;
  score: number;
  reasons: readonly FitReason[];
  /** Not seen before. */
  isNew: boolean;
  autoQueued: boolean;
  queued: boolean;
}

const small = "text-sm underline disabled:opacity-50";
const tones = {
  good: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  bad: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
} as const;

/** Matched roles with checkboxes; "Apply to selected" asks before anything is queued. */
export function MatchList({ items }: { items: readonly MatchItem[] }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [state, action, pending] = useActionState<JobsFormState, FormData>(async (prev, formData) => {
    const next = await jobMatchesAction(prev, formData);
    // React resets the form after an action; keep the state in step with it.
    setSelected(new Set());
    return next;
  }, {});

  const chosen = items.filter((i) => !i.queued && selected.has(i.id));
  const selectable = items.filter((i) => !i.queued);
  const none = chosen.length === 0 || pending;
  const allChosen = selectable.length > 0 && chosen.length === selectable.length;
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-medium">Matches ({items.length})</h2>
        {items.length > 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <label className="tap flex items-center gap-2 text-sm">
              <input type="checkbox" checked={allChosen} onChange={(e) => setSelected(new Set(e.target.checked ? selectable.map((i) => i.id) : []))} />
              Select all
            </label>
            <button
              type="submit"
              name="intent"
              value="queue"
              disabled={none}
              onClick={(e) => {
                const count = `${chosen.length} ${chosen.length === 1 ? "application" : "applications"}`;
                if (!window.confirm(`Queue ${count}? Each one is filled in and then waits for you to review and submit.`)) e.preventDefault();
              }}
              className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-50 dark:text-black"
            >
              {pending ? "Working…" : `Apply to selected (${chosen.length})`}
            </button>
            <button type="submit" name="intent" value="save" disabled={none} className={small}>Save</button>
            <button type="submit" name="intent" value="dismiss" disabled={none} className={`${small} text-red-600`}>Dismiss</button>
          </div>
        ) : null}
      </div>
      {state.message ? <p role="status" className="text-sm text-zinc-600 dark:text-zinc-400">{state.message}</p> : null}
      {state.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}
      {items.length === 0 ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          No matches to show. The worker reads the company lists on a schedule; press “Refresh now” to run it right away, or loosen your search.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {items.map((m) => (
            <li key={m.id} className="flex items-start gap-3 p-4">
              <label className="-m-3 shrink-0 p-3"><input type="checkbox" name="ids" value={m.id} checked={selected.has(m.id)} disabled={m.queued} onChange={(e) => toggle(m.id, e.target.checked)} aria-label={`Select ${m.title} at ${m.company}`} className="mt-1" /></label>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2">
                  <a href={m.url} target="_blank" rel="noopener noreferrer" className="tap break-words font-medium underline">{m.title}</a>
                  {m.isNew ? <span className="rounded bg-blue-600 px-1.5 text-xs font-semibold text-white">NEW</span> : null}
                  {m.autoQueued ? <span className="rounded bg-amber-100 px-1.5 text-xs font-medium text-amber-900">Auto-queued</span> : m.queued ? <span className="text-xs text-zinc-500">Queued</span> : null}
                </span>
                <span className="text-sm text-zinc-600 dark:text-zinc-400">{m.company}{m.location ? ` · ${m.location}` : ""}</span>
                <span className="text-xs text-zinc-500">{m.meta}</span>
                {m.known > 0 ? <KnownLink count={m.known} company={m.company} role={m.title} /> : null}
                <span className="flex flex-wrap gap-1 pt-1">
                  {m.reasons.map((r) => (
                    <span key={r.text} className={`rounded-full px-2 py-0.5 text-xs ${tones[r.tone]}`}>{r.text}</span>
                  ))}
                </span>
              </div>
              <span title="Fit score out of 100" className="ml-auto rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-medium dark:bg-zinc-800">{m.score}</span>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
