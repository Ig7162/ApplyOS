"use client";

import { useActionState } from "react";
import { saveParkAfterAction, type ParkFormState } from "@/app/profile/park-actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";

export function ParkAfterForm({ minutes }: { minutes: number }) {
  const [state, action, pending] = useActionState<ParkFormState, FormData>(saveParkAfterAction, {});
  return (
    <section aria-labelledby="park-title" className={`${cardClass} flex flex-col gap-4`}>
      <h2 id="park-title" className="text-lg font-semibold">When you are away</h2>
      <form action={action} className="flex flex-col gap-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Save a filled form for later after
          <input type="number" name="parkAfterMinutes" min={2} max={60} defaultValue={minutes} required className={`${fieldClass} !w-24`} />
          minutes without you
        </label>
        <p className="text-xs text-muted">It waits on the Review page and does not expire.</p>
        <Button type="submit" disabled={pending} className="self-start">Save</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </section>
  );
}
