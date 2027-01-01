"use client";

import { useActionState, useState } from "react";
import { createAndSignInAction, type CreateAndSignInState } from "@/app/applications/account-actions";
import { Button } from "@/components/ui/button";
import { submitKeeping } from "@/components/ui/settings-form";
import type { AccountApprovalItem } from "@/lib/site-approval";

/** One line per job stopped where an account can be made, all ticked, one confirmed tap. Demo mode: the list only. */
export function CreateAndSignIn({ items, demo }: { items: readonly AccountApprovalItem[]; demo: boolean }) {
  const [state, action, pending] = useActionState<CreateAndSignInState, FormData>(createAndSignInAction, {});
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const ticked = items.filter((i) => !skipped.has(i.applicationId));
  const sites = new Set(ticked.map((i) => i.host)).size;

  if (state.approved !== undefined) {
    return (
      <div role="status" className="flex flex-col gap-1 py-2 text-sm">
        <p>Started {state.approved}. A site may email you a link or code.</p>
        {state.waitingOnSite ? <p className="text-muted">{state.waitingOnSite} more on the same sites stay here.</p> : null}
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
  const question = `Create an account and sign in on ${sites} ${sites === 1 ? "site" : "sites"}? ApplyOS will use your name and email. Nothing is submitted.`;

  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm(question)) return e.preventDefault();
        submitKeeping(action)(e);
      }}
      aria-label="Accounts needed"
      className="flex flex-col gap-2 py-2"
    >
      <ul className="divide-y divide-line rounded-xl border border-line bg-card">
        {items.map((i) => (
          <li key={i.applicationId}>
            <label className="flex min-h-11 items-center gap-3 px-3 py-2.5 sm:px-4">
              <input type="checkbox" name="id" value={i.applicationId} checked={!skipped.has(i.applicationId)} onChange={(e) => toggle(i.applicationId, e.currentTarget.checked)} disabled={demo} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{i.company}{i.role ? ` · ${i.role}` : ""}</span>
                <span className="block break-words text-xs text-muted">{i.host}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {demo ? (
        <p className="text-sm text-muted">Demo mode is on: this is read only.</p>
      ) : (
        <Button type="submit" variant="secondary" disabled={pending || ticked.length === 0} className="self-stretch sm:self-start">
          Create and sign in
        </Button>
      )}
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
    </form>
  );
}
