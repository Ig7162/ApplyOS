"use client";

import { useActionState, useState } from "react";
import { approveWorkdayAccountsAction, type BulkApprovalState } from "@/app/applications/workday-actions";
import { Button } from "@/components/ui/button";
import { submitKeeping } from "@/components/ui/settings-form";
import type { WorkdayApprovalItem } from "@/lib/workday-approval";

/** One line per employer, all ticked, one tap. Demo mode: the list only. */
export function BulkApproval({ items, canCreate, demo }: { items: readonly WorkdayApprovalItem[]; canCreate: boolean; demo: boolean }) {
  const [state, action, pending] = useActionState<BulkApprovalState, FormData>(approveWorkdayAccountsAction, {});
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const count = items.filter((i) => !skipped.has(i.applicationId)).length;
  const locked = demo || !canCreate;

  if (state.approved !== undefined) {
    return (
      <div role="status" className="flex max-w-3xl flex-col gap-1 text-sm">
        <p>Started {state.approved}. Each employer may email you a link to verify the new account.</p>
        {state.failed ? <p className="text-danger-ink">{state.failed} could not be started. Open them from Today.</p> : null}
      </div>
    );
  }

  const toggle = (id: string, on: boolean) => {
    const next = new Set(skipped);
    if (on) next.delete(id);
    else next.add(id);
    setSkipped(next);
  };

  return (
    <form action={action} onSubmit={submitKeeping(action)} className="flex max-w-3xl flex-col gap-3">
      <ul className="divide-y divide-line rounded-xl border border-line bg-card">
        {items.map((i) => (
          <li key={i.tenantHost}>
            <label className="flex min-h-11 items-center gap-3 px-3 py-2.5 sm:px-4">
              <input type="checkbox" name="id" value={i.applicationId} checked={!skipped.has(i.applicationId)} onChange={(e) => toggle(i.applicationId, e.currentTarget.checked)} disabled={locked} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{i.company}</span>
                <span className="block break-words text-xs text-muted">
                  {i.tenantHost}
                  {i.jobs > 1 ? ` · ${i.jobs} jobs. One is filled now; open the others once the account is verified.` : ""}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {demo ? <p className="text-sm text-muted">Demo mode is on: this is read only.</p> : null}
      {!canCreate ? <p className="text-sm text-muted">Saving accounts isn’t set up on this server yet.</p> : null}
      {locked ? null : (
        <Button type="submit" variant="primary" disabled={pending || count === 0} className="self-stretch sm:self-start">
          {count === 1 ? "Create 1 account" : `Create ${count} accounts`}
        </Button>
      )}
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
    </form>
  );
}
