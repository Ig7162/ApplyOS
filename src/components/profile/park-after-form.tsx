"use client";

import { submitKeeping } from "@/components/ui/settings-form";
import { useActionState } from "react";
import { saveParkAfterAction, type ParkFormState } from "@/app/profile/park-actions";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";

export function ParkAfterForm({ minutes, freeSlotMinutes }: { minutes: number; freeSlotMinutes: number }) {
  const [state, action, pending] = useActionState<ParkFormState, FormData>(saveParkAfterAction, {});
  return (
    <FeatureCard collapsible level={3} title="When you are away" status={`Saves a form after ${minutes} min · ${freeSlotMinutes > 0 ? `frees the slot after ${freeSlotMinutes} min` : "never frees the slot early"}`}>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Save a filled form for later after
          <input type="number" name="parkAfterMinutes" min={2} max={60} defaultValue={minutes} required className={`${fieldClass} !w-24`} />
          minutes without you
        </label>
        <p className="text-xs text-muted">It waits on the Review page and does not expire.</p>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Free the slot: if another job is waiting, save it after
          <input type="number" name="freeSlotAfterMinutes" min={0} max={30} defaultValue={freeSlotMinutes} required className={`${fieldClass} !w-24`} />
          idle minutes
        </label>
        <p className="text-xs text-muted">0 turns this off.</p>
        <Button type="submit" disabled={pending} className="self-start">Save</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </FeatureCard>
  );
}
