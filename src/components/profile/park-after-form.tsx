"use client";

import { useActionState } from "react";
import { saveParkAfterAction, type ParkFormState } from "@/app/profile/park-actions";

export function ParkAfterForm({ minutes }: { minutes: number }) {
  const [state, action, pending] = useActionState<ParkFormState, FormData>(saveParkAfterAction, {});
  return (
    <section aria-labelledby="park-title" className="flex flex-col gap-3">
      <h2 id="park-title" className="text-lg font-semibold">When you are away</h2>
      <form action={action} className="flex flex-col gap-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Save a filled form for later after
          <input type="number" name="parkAfterMinutes" min={2} max={60} defaultValue={minutes} required className="w-20 rounded border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700" />
          minutes without you
        </label>
        <p className="text-xs text-zinc-500">It waits on the Review page and does not expire.</p>
        <button type="submit" disabled={pending} className="self-start rounded border border-zinc-300 px-3 py-1 text-sm dark:border-zinc-700">
          Save
        </button>
        {state.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-green-700">Saved.</p> : null}
      </form>
    </section>
  );
}
