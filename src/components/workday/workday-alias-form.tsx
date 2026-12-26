"use client";

import { useActionState } from "react";
import { saveWorkdayAliasAction, type AliasFormState } from "@/app/profile/workday-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";

export function WorkdayAliasForm({ alias, profileEmail }: { alias: string | null; profileEmail: string }) {
  const [state, action, pending] = useActionState<AliasFormState, FormData>(saveWorkdayAliasAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm">
        Email for new Workday accounts
        <input type="email" name="email" maxLength={254} defaultValue={alias ?? ""} placeholder={profileEmail} className={fieldClass} />
      </label>
      <p className="text-xs text-muted">Leave empty to use your profile email. Existing accounts keep theirs.</p>
      <Button type="submit" disabled={pending} className="self-start">Save</Button>
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
      {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
    </form>
  );
}
