"use client";

import { useActionState } from "react";
import { saveCompanyCapAction, type CompanyCapFormState } from "@/app/profile/company-cap-actions";
import { submitKeeping } from "@/components/ui/settings-form";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";

export function CompanyCapForm({ cap }: { cap: number }) {
  const [state, action, pending] = useActionState<CompanyCapFormState, FormData>(saveCompanyCapAction, {});
  return (
    <FeatureCard collapsible level={3} title="Limit per company" status={`ApplyOS starts at most ${cap} a month at one company`}>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Most applications at one company in 30 days
          <input type="number" name="cap" min={1} max={20} defaultValue={cap} required className={`${fieldClass} !w-24`} />
        </label>
        <p className="text-sm text-muted">Applies to jobs ApplyOS queues by itself and to several you queue at once. Queuing one yourself, or pasting its link, always works.</p>
        <Button type="submit" disabled={pending} className="self-start">Save limit</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </FeatureCard>
  );
}
