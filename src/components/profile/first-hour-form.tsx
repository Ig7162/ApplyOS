"use client";

import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { useActionState } from "react";
import { saveFirstHourAction, type FirstHourFormState } from "@/app/profile/first-hour-actions";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import type { FirstHourSettings } from "@/domain/first-hour";

export function FirstHourForm({ settings }: { settings: FirstHourSettings }) {
  const [state, action, pending] = useActionState<FirstHourFormState, FormData>(saveFirstHourAction, {});
  return (
    <FeatureCard collapsible level={3} title="First-hour mode" status={settings.enabled ? `On · fit ${settings.minFit}+, up to ${settings.maxPerDay} a day` : "Off"}>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <Switch
          name="enabled"
          label="Apply in the first hour"
          description="Starts strong new jobs right away. You still review before submit unless automatic submission is on."
          defaultChecked={settings.enabled}
          onChange={saveOnChange()}
        />
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Minimum fit score
          <input type="number" name="minFit" min={60} max={100} defaultValue={settings.minFit} required className={`${fieldClass} !w-24`} />
        </label>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Most jobs a day
          <input type="number" name="maxPerDay" min={1} max={20} defaultValue={settings.maxPerDay} required className={`${fieldClass} !w-24`} />
        </label>
        <Button type="submit" disabled={pending} className="self-start">Save numbers</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </FeatureCard>
  );
}
