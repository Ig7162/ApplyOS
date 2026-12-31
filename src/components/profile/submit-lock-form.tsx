"use client";

import { useActionState } from "react";
import { saveSubmitLockAction, type SubmitLockFormState } from "@/app/profile/submit-lock-actions";
import { FeatureCard } from "@/components/ui/feature-card";
import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { Switch } from "@/components/ui/switch";

export function SubmitLockForm({ locked }: { locked: boolean }) {
  const [state, action] = useActionState<SubmitLockFormState, FormData>(saveSubmitLockAction, {});
  return (
    <FeatureCard collapsible level={3} title="Submit lock" status={locked ? "On · nothing can be sent" : "Off · turn it on for a test round"}>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <Switch
          name="enabled"
          defaultChecked={locked}
          label="Lock Submit for a test round"
          description="Forms are still filled, and you can still answer questions here. Nothing is sent, and automatic submission waits."
          onChange={saveOnChange(undefined, "Turn the submit lock off? Applications can be sent again.")}
        />
        <p className="text-xs text-muted">
          While it is on you can watch the live view but not take control, because the site&apos;s own Submit button is there. Sign-ins and
          CAPTCHAs have to wait until you turn it off. The switch saves itself.
        </p>
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </FeatureCard>
  );
}
