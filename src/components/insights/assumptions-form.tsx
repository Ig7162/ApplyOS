"use client";

import { useActionState } from "react";
import { saveTimeAssumptionsAction, type AssumptionsState } from "@/app/insights/actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";

export function AssumptionsForm({ secondsPerField, overheadSeconds }: { secondsPerField: number; overheadSeconds: number }) {
  const [state, action, pending] = useActionState<AssumptionsState, FormData>(saveTimeAssumptionsAction, {});
  return (
    <form action={action} key={`${secondsPerField}:${overheadSeconds}`} className="flex flex-wrap items-end gap-3 text-sm">
      <label className="flex flex-col gap-1">
        Seconds to fill one field by hand
        <input type="number" name="secondsPerField" required min={1} max={600} step={1} defaultValue={secondsPerField} className={`${fieldClass} !w-40`} />
      </label>
      <label className="flex flex-col gap-1">
        Extra seconds per application
        <input type="number" name="overheadSeconds" required min={0} max={3600} step={1} defaultValue={overheadSeconds} className={`${fieldClass} !w-40`} />
      </label>
      <Button type="submit" disabled={pending}>Save assumptions</Button>
      {state.message ? <span role="status" className="text-muted">{state.message}</span> : null}
      {state.error ? <span role="alert" className="text-danger-ink">{state.error}</span> : null}
    </form>
  );
}
