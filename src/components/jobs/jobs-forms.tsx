"use client";

import { useActionState } from "react";
import { addCompanyAction, deleteSearchAction, saveCriteriaAction, type JobsFormState } from "@/app/jobs/actions";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { fieldClass as field } from "@/components/ui/field";
import type { JobCriteria } from "@/db/types";

function Status({ state }: { state: JobsFormState }) {
  return (
    <>
      {state.message ? <span role="status" className="text-sm text-muted">{state.message}</span> : null}
      {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
    </>
  );
}

export function DeleteSearchForm({ id, name }: { id: string; name: string }) {
  return (
    <form action={deleteSearchAction}>
      <input type="hidden" name="id" value={id} />
      <ConfirmButton message={`Delete the search "${name}"?`} className="tap text-sm text-danger-ink underline">Delete this search</ConfirmButton>
    </form>
  );
}

export function CriteriaForm({ criteria, id, name }: { criteria: JobCriteria; id?: string; name: string }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveCriteriaAction, {});
  const err = state.fieldErrors ?? {};
  const text = (name: keyof JobCriteria, label: string, value: readonly string[], hint: string) => (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <input name={name} defaultValue={value.join(", ")} className={field} />
      <span className="text-xs text-muted">{hint}</span>
      {err[name] ? <span role="alert" className="text-danger-ink">{err[name]?.[0]}</span> : null}
    </label>
  );
  return (
    <form action={action} aria-label="Your search" className="flex flex-col gap-3">
      {id ? <input type="hidden" name="searchId" value={id} /> : null}
      <label className="flex flex-col gap-1 text-sm">
        Name
        <input name="searchName" required maxLength={40} defaultValue={name} placeholder="Remote data" className={field} />
      </label>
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
          <input type="number" name="maxYears" min={0} max={15} defaultValue={criteria.maxYears} className={`${field} !w-20`} />
          years
        </label>
      </div>
      {err.maxYears ? <span role="alert" className="text-sm text-danger-ink">{err.maxYears[0]}</span> : null}
      <div className="flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={pending}>{pending ? "Saving…" : "Save search"}</Button>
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
        {err.company ? <span role="alert" className="text-danger-ink">{err.company[0]}</span> : null}
      </label>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? "Adding…" : "Add"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}
