"use client";

import { useActionState } from "react";
import { saveRunCapAction, type JobsFormState } from "@/app/jobs/actions";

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
          className="w-20 rounded-md border border-zinc-300 bg-white px-2 py-1 text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
        />
      </label>
      <button type="submit" disabled={pending} className="underline">Save limit</button>
      {state.message ? <span role="status" className="text-zinc-600 dark:text-zinc-400">{state.message}</span> : null}
      {state.error ? <span role="alert" className="text-red-600">{state.error}</span> : null}
    </form>
  );
}
