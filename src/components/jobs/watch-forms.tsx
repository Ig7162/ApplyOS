"use client";

import { useActionState } from "react";
import type { JobsFormState } from "@/app/jobs/actions";
import { addWatchAction, findStartupsNowAction, saveAutoWatchAction, saveFeedSettingsAction } from "@/app/jobs/watchlist/actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";

function Status({ state }: { state: JobsFormState }) {
  return (
    <>
      {state.message ? <span role="status" className="text-sm text-muted">{state.message}</span> : null}
      {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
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
          className={fieldClass}
        />
        {state.fieldErrors?.link ? <span role="alert" className="text-danger-ink">{state.fieldErrors.link[0]}</span> : null}
      </label>
      <Button type="submit" variant="primary" className="self-start" disabled={pending}>{pending ? "Adding…" : "Watch"}</Button>
      <Status state={state} />
    </form>
  );
}

export function FeedSettingsForm({ emailAlerts, autoQueue }: { emailAlerts: boolean; autoQueue: boolean }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveFeedSettingsAction, {});
  return (
    <form action={action} className="flex flex-col gap-2 text-sm">
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" name="emailAlerts" defaultChecked={emailAlerts} /> Email me new matches (at most one email per 30 minutes)
      </label>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" name="autoQueue" defaultChecked={autoQueue} /> Auto-queue the best new matches (uses your daily limit; you still review and submit each one)
      </label>
      <Button type="submit" className="self-start" disabled={pending}>Save</Button>
      <Status state={state} />
    </form>
  );
}

export function AutoWatchForm({ on }: { on: boolean }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveAutoWatchAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <Switch
        name="autoWatch"
        label="Watch matching startups automatically"
        description="Off: startups with a matching role are only suggested. Companies you removed stay removed."
        defaultChecked={on}
      />
      <Button type="submit" className="self-start" disabled={pending}>Save</Button>
      <Status state={state} />
    </form>
  );
}

export function FindStartupsForm() {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(findStartupsNowAction, {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <Button type="submit" className="self-start" disabled={pending}>{pending ? "Asking…" : "Find startups now"}</Button>
      <Status state={state} />
    </form>
  );
}
