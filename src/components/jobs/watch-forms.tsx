"use client";

import { useActionState } from "react";
import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import type { JobsFormState } from "@/app/jobs/actions";
import { addWatchAction, findBoardAction, findStartupsNowAction, removeBrokenWatchAction, saveAutoWatchAction, saveFeedSettingsAction } from "@/app/jobs/watchlist/actions";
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

/** Both switches save as they are flipped; turning auto-queue on asks first. */
export function FeedSettingsForm({ emailAlerts, autoQueue }: { emailAlerts: boolean; autoQueue: boolean }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveFeedSettingsAction, {});
  return (
    <form onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
      <Switch
        name="emailAlerts"
        label="Email me new matches"
        description="At most one email per 30 minutes."
        defaultChecked={emailAlerts}
        disabled={pending}
        onChange={saveOnChange()}
      />
      <Switch
        name="autoQueue"
        label="Queue the best new matches"
        description="Uses your daily limit. You review and submit each one, unless automatic submission is on."
        defaultChecked={autoQueue}
        disabled={pending}
        onChange={saveOnChange("Queue the best new matches without asking each time? Each one uses your daily limit, and with automatic submission on it can be sent without you.")}
      />
      <Status state={state} />
    </form>
  );
}

export function AutoWatchForm({ on }: { on: boolean }) {
  const [state, action, pending] = useActionState<JobsFormState, FormData>(saveAutoWatchAction, {});
  return (
    <form onSubmit={submitKeeping(action)} className="flex flex-col gap-2">
      <Switch
        name="autoWatch"
        label="Watch matching startups automatically"
        description="Off: startups with a matching role are only suggested. Companies you removed stay removed."
        defaultChecked={on}
        disabled={pending}
        onChange={saveOnChange()}
      />
      <Status state={state} />
    </form>
  );
}

/**
 * "Find it" and "Remove" for a watch whose board is gone. Rendered on every row so that what "Find it" said stays
 * once the row is no longer broken.
 */
export function BrokenBoardActions({ id, name, broken }: { id: string; name: string; broken: boolean }) {
  const [found, find, finding] = useActionState<JobsFormState, FormData>(findBoardAction, {});
  const [removed, remove, removing] = useActionState<JobsFormState, FormData>(removeBrokenWatchAction, {});
  if (!broken && !found.message) return null;
  return (
    <div className="flex basis-full flex-wrap items-center gap-2 pb-1">
      {broken ? (
        <>
          <form action={find}>
            <input type="hidden" name="id" value={id} />
            <Button type="submit" disabled={finding || removing}>{finding ? "Looking…" : "Find it"}<span className="sr-only">: {name}</span></Button>
          </form>
          <form action={remove}>
            <input type="hidden" name="id" value={id} />
            <Button type="submit" variant="ghost" disabled={finding || removing}>Remove<span className="sr-only">: {name}</span></Button>
          </form>
        </>
      ) : null}
      <Status state={found} />
      <Status state={removed} />
    </div>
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
