"use client";

import { useActionState } from "react";
import { recordOutcomeAction, undoOutcomeAction, type OutcomeFormState } from "@/app/applications/outcome-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { NOTE_MAX, OUTCOME_LABELS, OUTCOME_STAGES } from "@/domain/outcomes";

/** "Update status" on a submitted application. `summary` is what is recorded now, or null. */
export function OutcomeMenu({ applicationId, summary, calendar = [] }: { applicationId: string; summary: string | null; calendar?: readonly ("interview" | "offer")[] }) {
  const [state, action, pending] = useActionState<OutcomeFormState, FormData>(recordOutcomeAction, {});
  return (
    <div className="flex w-full flex-col gap-2 text-sm">
      {summary ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-medium">{summary}</span>
          <form action={undoOutcomeAction}>
            <input type="hidden" name="applicationId" value={applicationId} />
            <button type="submit" className="tap text-xs text-link underline">Undo last update</button>
          </form>
        </div>
      ) : null}
      {calendar.map((event) => (
        <a key={event} href={`/api/applications/${applicationId}/calendar?event=${event}`} className="tap text-xs text-link underline">
          Add {event === "interview" ? "interview" : "offer deadline"} to calendar
        </a>
      ))}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-link underline">Update status</summary>
        <form action={action} className="grid gap-3 pt-2 sm:grid-cols-2">
          <input type="hidden" name="applicationId" value={applicationId} />
          <label className="flex flex-col gap-1">
            What happened
            <select name="stage" required defaultValue="REPLIED" className={fieldClass}>
              {OUTCOME_STAGES.map((s) => <option key={s} value={s}>{OUTCOME_LABELS[s]}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            When (blank = today)
            <input type="date" name="on" className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1">
            Interview time (interviews only)
            <input type="datetime-local" name="interviewAt" className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1">
            Offer deadline (offers only)
            <input type="date" name="offerDeadline" className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1">
            Note (optional)
            <input type="text" name="note" maxLength={NOTE_MAX} className={fieldClass} />
          </label>
          <Button type="submit" variant="primary" disabled={pending} className="sm:col-span-2 sm:justify-self-start">{pending ? "Saving…" : "Save"}</Button>
        </form>
      </details>
      {state.message ? <p role="status" className="text-muted">{state.message}</p> : null}
      {state.error ? <p role="alert" className="text-danger-ink">{state.error}</p> : null}
    </div>
  );
}
