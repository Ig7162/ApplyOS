"use client";

import { useActionState } from "react";
import { addCompanyAction, saveCriteriaAction, type JobsFormState } from "@/app/jobs/actions";
import type { JobCriteria } from "@/db/types";

const field =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50";
const button =
  "rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black";

function Status({ state }: { state: JobsFormState }) {
  return (
    <>
      {state.message ? <span role="status" className="text-sm text-zinc-600 dark:text-zinc-400">{state.message}</span> : null}
      {state.error ? <span role="alert" className="text-sm text-red-600">{state.error}</span> : null}
    </>
  );
}

export function CriteriaForm({ criteria }: { criteria: JobCriteria }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveCriteriaAction, {});
  const err = state.fieldErrors ?? {};
  const text = (name: keyof JobCriteria, label: string, value: readonly string[], hint: string) => (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input name={name} defaultValue={value.join(", ")} className={field} />
      <span className="text-xs text-zinc-500">{hint}</span>
      {err[name] ? <span role="alert" className="text-red-600">{err[name]?.[0]}</span> : null}
    </label>
  );
  return (
    <form action={action} className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-medium">Your search</h2>
      {text("titleKeywords", "Job titles", criteria.titleKeywords, "A title must contain one of these. Separate with commas.")}
      {text("requireAnyOf", "…and one of", criteria.requireAnyOf, "Keeps “associate” to engineering roles. Leave empty to skip this check.")}
      {text("excludeWords", "Skip titles containing", criteria.excludeWords, "Seniority words and levels like II or III.")}
      <div className="grid gap-3 sm:grid-cols-2">
        {text("cities", "Preferred cities", criteria.cities, "These rank first.")}
        {text("states", "Preferred states", criteria.states, "Two-letter codes, like NC. These rank next.")}
      </div>
      <div className="flex flex-wrap items-center gap-6 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" name="includeRemote" defaultChecked={criteria.includeRemote} /> Include remote</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="usOnly" defaultChecked={criteria.usOnly} /> United States only</label>
        <label className="flex items-center gap-2">
          Skip roles asking for more than
          <input type="number" name="maxYears" min={0} max={15} defaultValue={criteria.maxYears} className={`${field} w-16`} />
          years
        </label>
      </div>
      {err.maxYears ? <span role="alert" className="text-sm text-red-600">{err.maxYears[0]}</span> : null}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={button}>{pending ? "Saving…" : "Save search"}</button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function AddCompanyForm() {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(addCompanyAction, {});
  const err = state.fieldErrors ?? {};
  return (
    <form action={action} className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm">
        Add a company
        <input name="company" required maxLength={300} placeholder="https://jobs.lever.co/… or greenhouse:name" className={field} />
        {err.company ? <span role="alert" className="text-red-600">{err.company[0]}</span> : null}
      </label>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={button}>{pending ? "Adding…" : "Add"}</button>
        <Status state={state} />
      </div>
    </form>
  );
}
