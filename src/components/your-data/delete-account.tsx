"use client";

import { useActionState } from "react";
import { deleteAccountAction, type DeleteAccountState } from "@/app/your-data/actions";
import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { DELETED_WITH_ACCOUNT, NOT_DELETED } from "@/domain/your-data";

const listClass = "mt-1.5 list-disc pl-5 text-sm text-muted";

export function DeleteAccount({ demo }: { demo: boolean }) {
  const [state, action, pending] = useActionState<DeleteAccountState, FormData>(deleteAccountAction, {});
  return (
    <FeatureCard collapsible id="delete-account" title="Delete my account" status="Removes everything here for good.">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <h3 className="text-sm font-semibold">Deleted right away</h3>
          <ul className={listClass}>{DELETED_WITH_ACCOUNT.map((line) => <li key={line}>{line}</li>)}</ul>
        </div>
        <div>
          <h3 className="text-sm font-semibold">Not deleted by this</h3>
          <ul className={listClass}>{NOT_DELETED.map((line) => <li key={line}>{line}</li>)}</ul>
        </div>
      </div>
      {demo ? (
        <p className="text-sm text-muted">Turn off demo mode to delete your account.</p>
      ) : (
        <form action={action} className="flex max-w-sm flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            Type your account&apos;s email
            <input type="email" name="email" required maxLength={254} autoComplete="off" className={fieldClass} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Your ApplyOS password
            <input type="password" name="password" required maxLength={128} autoComplete="current-password" className={fieldClass} />
          </label>
          {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
          <ConfirmButton message="Delete your account and everything in it? This can't be undone." disabled={pending} className={buttonClass("danger", "self-start border border-line-strong")}>
            {pending ? "Deleting…" : "Delete my account"}
          </ConfirmButton>
        </form>
      )}
    </FeatureCard>
  );
}
