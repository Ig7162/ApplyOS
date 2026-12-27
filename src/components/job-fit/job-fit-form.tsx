"use client";

import { startTransition, useActionState } from "react";
import { simulateJobFitAction, type JobFitState } from "@/app/job-fit/actions";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import type { PostingChoice } from "@/db/ats-mirror";
import { JobFitReport } from "./report";

export function JobFitForm({ choices, selected }: { choices: PostingChoice[]; selected: string }) {
  const [state, action, pending] = useActionState<JobFitState, FormData>(simulateJobFitAction, {});
  return (
    <>
      <form
        // Submitting by hand keeps what was typed: a form `action` would clear it.
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          startTransition(() => action(data));
        }}
        className={`${cardClass} flex flex-col gap-3`}
      >
        {choices.length > 0 ? (
          <label className="flex flex-col gap-1 text-sm font-medium">
            Application
            <select name="applicationId" className={fieldClass} defaultValue={selected}>
              <option value="">None (paste a posting)</option>
              {choices.map((c) => (
                <option key={c.applicationId} value={c.applicationId}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {/* With an application to pick, pasting is the second way in and stays folded. The fields still post. */}
        <details open={choices.length === 0}>
          <summary className="tap cursor-pointer py-2 text-sm font-medium text-link underline">
            {choices.length > 0 ? "Paste a posting instead" : "Paste a job posting"}
          </summary>
          <div className="mt-2 flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Job title (optional)
          <input name="title" maxLength={200} className={fieldClass} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Job posting
          <textarea name="posting" rows={7} maxLength={20000} className={fieldClass} />
        </label>
          </div>
        </details>
        <button type="submit" disabled={pending} className={buttonClass("primary", "self-start")}>
          {pending ? "Reading…" : "Check my resume"}
        </button>
      </form>
      <div aria-live="polite">
        {state.error ? <p className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.variants ? <JobFitReport variants={state.variants} request={state.request} draft={state.draft} project={state.project} /> : null}
      </div>
    </>
  );
}
