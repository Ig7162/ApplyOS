"use client";

import { useActionState } from "react";
import { saveVacationAction, type VacationFormState } from "@/app/profile/vacation-actions";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { Switch } from "@/components/ui/switch";

export function VacationForm({ on, until }: { on: boolean; until: string | null }) {
  const [state, action] = useActionState<VacationFormState, FormData>(saveVacationAction, {});
  return (
    <form id="vacation" onSubmit={submitKeeping(action)} className={`${cardClass} flex flex-col gap-3`}>
      <Switch name="on" label="Vacation" description="No new runs, queueing or notifications. Nothing is lost." defaultChecked={on} onChange={saveOnChange()} />
      <label className="flex flex-col gap-1 text-sm">
        Last day off (optional)
        <input type="date" name="until" defaultValue={until ?? ""} onChange={saveOnChange()} className={`${fieldClass} sm:max-w-52`} />
      </label>
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
    </form>
  );
}
