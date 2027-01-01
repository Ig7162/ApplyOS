"use client";

import { useActionState } from "react";
import { bulkApplicationsAction, type QueueFormState } from "@/app/applications/actions";
import { buttonClass } from "@/components/ui/button";

export const BULK_FORM_ID = "bulk-applications";

/** The rows' tick boxes belong to this form (`form={BULK_FORM_ID}`). Both actions ask first. */
export function BulkBar() {
  const [state, action, pending] = useActionState<QueueFormState, FormData>(bulkApplicationsAction, {});
  const confirmFirst = (what: (n: string) => string) => (e: React.MouseEvent<HTMLButtonElement>) => {
    const form = e.currentTarget.form;
    const n = form ? new FormData(form).getAll("ids").length : 0;
    // Nothing ticked: let the action say so.
    if (n > 0 && !window.confirm(what(`${n} ${n === 1 ? "application" : "applications"}`))) e.preventDefault();
  };
  return (
    <form id={BULK_FORM_ID} action={action} aria-label="Ticked applications" className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted">Ticked:</span>
      <button type="submit" name="intent" value="retry" disabled={pending} className={buttonClass("secondary")}
        onClick={confirmFirst((n) => `Retry ${n}? Each uses one of today's runs. Any that may already have been sent are skipped.`)}>
        Retry
      </button>
      <button type="submit" name="intent" value="discard" disabled={pending} className={`${buttonClass("ghost")} text-danger-ink!`}
        onClick={confirmFirst((n) => `Discard ${n}? The filled forms are thrown away. You can undo for a few minutes.`)}>
        Discard
      </button>
      {state.message ? <p role="status" className="basis-full text-sm">{state.message}</p> : null}
      {state.error ? <p role="alert" className="basis-full text-sm text-danger-ink">{state.error}</p> : null}
    </form>
  );
}
