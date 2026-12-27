"use client";

import { useActionState } from "react";
import { saveEmployerAction } from "@/app/setup/actions";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { EmployerDetails } from "@/db/types";

export interface PastJob {
  key: string;
  company: string;
  title: string;
  saved?: EmployerDetails | undefined;
}

const INPUTS = [
  ["addressLine1", "Street address", 120],
  ["city", "City", 80],
  ["state", "State", 60],
  ["zip", "ZIP code", 20],
  ["county", "County", 60],
  ["country", "Country", 60],
  ["reasonForLeaving", "Reason for leaving", 300],
] as const;

function Job({ job }: { job: PastJob }) {
  const [state, action, pending] = useActionState(saveEmployerAction, {});
  return (
    <li>
      <details>
        <summary className="tap flex min-h-11 cursor-pointer items-center justify-between gap-3 px-4 text-sm font-medium">
          <span className="min-w-0 break-words">{job.company} · {job.title}</span>
          <span className="shrink-0 text-xs text-muted">{job.saved ? "Saved" : "Not set"}</span>
        </summary>
        <form action={action} className="flex flex-col gap-2 p-4 pt-0">
          <input type="hidden" name="key" value={job.key} />
          {INPUTS.map(([name, label, max]) => (
            <label key={name} className="flex flex-col gap-1 text-[0.8125rem] text-muted">
              {label}
              <input name={name} maxLength={max} defaultValue={job.saved?.[name] ?? (name === "country" ? "United States" : "")} className={fieldClass} />
            </label>
          ))}
          <div className="flex items-center gap-3">
            <button type="submit" disabled={pending} className={buttonClass("secondary")}>Save</button>
            <span role="status" className={`text-[0.8125rem] ${state.error ? "text-danger-ink" : "text-muted"}`}>
              {pending ? "Saving…" : state.error ?? (state.saved ? "Saved" : "")}
            </span>
          </div>
        </form>
      </details>
    </li>
  );
}

/** Where each saved job was, for forms that ask it per job. Demo mode shows the list only. */
export function PastEmployers({ jobs, demo }: { jobs: PastJob[]; demo: boolean }) {
  return (
    <section aria-labelledby="employers-title" className="flex max-w-2xl flex-col gap-2 border-t border-line pt-4">
      <h2 id="employers-title" className="text-base font-semibold">Your past employers</h2>
      <p className="text-[0.8125rem] text-muted">Some forms ask where each job was. Only what you type here is filled in, and none of it goes to AI.</p>
      <ul className="divide-y divide-line rounded-xl border border-line bg-card">
        {jobs.map((job) =>
          demo ? <li key={job.key} className="p-4 text-sm">{job.company} · {job.title} (hidden in demo mode)</li> : <Job key={job.key} job={job} />,
        )}
      </ul>
    </section>
  );
}
