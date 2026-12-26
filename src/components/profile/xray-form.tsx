"use client";

import { useActionState } from "react";
import { saveXraySettingsAction, type XrayFormState } from "@/app/profile/xray-actions";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { submitKeeping } from "@/components/ui/settings-form";
import { Switch } from "@/components/ui/switch";

export function XrayForm({ enabled, waitMinutes }: { enabled: boolean; waitMinutes: number }) {
  const [state, action, pending] = useActionState<XrayFormState, FormData>(saveXraySettingsAction, {});
  return (
    <FeatureCard collapsible level={3} title="Read forms first" status={enabled ? `On · waits up to ${waitMinutes} min for your answers` : "Off"}>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <Switch name="enabled" defaultChecked={enabled} label="Read forms first" description="Look at each form before filling it, and ask you everything at once." />
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Wait for your answers up to
          <input type="number" name="waitMinutes" min={0} max={240} defaultValue={waitMinutes} required className={`${fieldClass} !w-24`} />
          minutes
        </label>
        <p className="text-xs text-muted">Then it runs as usual. “Do it now” and first-hour jobs never wait.</p>
        <Button type="submit" disabled={pending} className="self-start">Save</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </FeatureCard>
  );
}
