"use client";

import { submitKeeping } from "@/components/ui/settings-form";
import { useActionState } from "react";
import { saveKeepOpenAction, type KeepOpenState } from "@/app/profile/keep-open-actions";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { KEEP_OPEN_CHOICES } from "@/domain/hold-policy";

const words = (s: number) => (s < 60 ? `${s} seconds` : `${Math.round(s / 60)} minutes`);

export function KeepOpenForm({ seconds }: { seconds: number }) {
  const [state, action, pending] = useActionState<KeepOpenState, FormData>(saveKeepOpenAction, {});
  const choices: number[] = [...new Set<number>([...KEEP_OPEN_CHOICES, seconds])].sort((a, b) => a - b);
  return (
    <FeatureCard collapsible level={3} title="When you are away" status={`Keeps a form open for ${words(seconds)}, then saves your place`}>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <label className="flex flex-wrap items-center gap-2 text-sm">
          How long to keep a form open for me
          <select name="keepOpenSeconds" defaultValue={seconds} className={`${fieldClass} !w-40`}>
            {choices.map((s) => (
              <option key={s} value={s}>{words(s)}</option>
            ))}
          </select>
        </label>
        <p className="text-xs text-muted">
          Longer while you are looking at it. After that the next job starts; once you answer, this one fills itself again and carries on.
        </p>
        <Button type="submit" disabled={pending} className="self-start">Save</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </FeatureCard>
  );
}
