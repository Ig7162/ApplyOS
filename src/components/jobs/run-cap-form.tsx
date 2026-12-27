"use client";

import { useActionState } from "react";
import { saveRunCapAction, type JobsFormState } from "@/app/jobs/actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";

export function RunCapForm({ cap, used }: { cap: number; used: number }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveRunCapAction, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-3 text-sm">
      <span>{used} of {cap} runs used today.</span>
      <label className="flex items-center gap-2">
        Daily limit
        <input
          type="number"
          name="dailyRunCap"
          min={1}
          max={100}
          required
          defaultValue={cap}
          className={`${fieldClass} !w-24`}
        />
      </label>
      <Button type="submit" disabled={pending}>Save limit</Button>
      {state.message ? <span role="status" className="text-muted">{state.message}</span> : null}
      {state.error ? <span role="alert" className="text-danger-ink">{state.error}</span> : null}
    </form>
  );
}
