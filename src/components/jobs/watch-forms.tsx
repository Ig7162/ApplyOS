"use client";

import { useActionState } from "react";
import type { JobsFormState } from "@/app/jobs/actions";
import { addWatchAction, saveFeedSettingsAction } from "@/app/jobs/watchlist/actions";

const button = "self-start rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black";

function Status({ state }: { state: JobsFormState }) {
  return (
    <>
      {state.message ? <span role="status" className="text-sm text-zinc-600 dark:text-zinc-400">{state.message}</span> : null}
      {state.error ? <span role="alert" className="text-sm text-red-600">{state.error}</span> : null}
    </>
  );
}

export function AddWatchForm() {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(addWatchAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm">
        Paste any job or board link
        <input
          name="link"
          required
          maxLength={500}
          placeholder="https://jobs.ashbyhq.com/… or greenhouse:name"
          className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
        />
        {state.fieldErrors?.link ? <span role="alert" className="text-red-600">{state.fieldErrors.link[0]}</span> : null}
      </label>
      <button type="submit" disabled={pending} className={button}>{pending ? "Adding…" : "Watch"}</button>
      <Status state={state} />
    </form>
  );
}

export function FeedSettingsForm({ emailAlerts, autoQueue }: { emailAlerts: boolean; autoQueue: boolean }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveFeedSettingsAction, {});
  return (
    <form action={action} className="flex flex-col gap-2 text-sm">
      <label className="flex items-center gap-2">
        <input type="checkbox" name="emailAlerts" defaultChecked={emailAlerts} /> Email me new matches (at most one email per 30 minutes)
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" name="autoQueue" defaultChecked={autoQueue} /> Auto-queue the best new matches (uses your daily limit; you still review and submit each one)
      </label>
      <button type="submit" disabled={pending} className={button}>Save</button>
      <Status state={state} />
    </form>
  );
}
