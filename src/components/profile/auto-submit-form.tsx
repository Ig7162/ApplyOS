"use client";

import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { useActionState } from "react";
import { saveAutoSubmitAction, type AutoSubmitFormState } from "@/app/profile/auto-submit-actions";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";

export function AutoSubmitForm(props: {
  enabled: boolean;
  dailyCap: number;
  allowAiEssays: boolean;
  blockedCompanies: string[];
  neverSubmitted: readonly string[];
}) {
  const [state, action, pending] = useActionState<AutoSubmitFormState, FormData>(saveAutoSubmitAction, {});
  return (
    <FeatureCard collapsible level={3} title="Automatic submission" status={props.enabled ? `On · at most ${props.dailyCap} a day` : "Off · you press Submit"}>
      <p className="rounded-[10px] bg-warn px-3 py-2.5 text-sm text-warn-ink">
        Automatic submissions can&apos;t be undone. Only applications that pass every check are sent; the rest wait for you.
      </p>
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-3">
        <Switch
          name="enabled"
          defaultChecked={props.enabled}
          label="Submit applications automatically"
          onChange={saveOnChange("Turn on automatic submission? Applications that pass every check are then sent without you, and can't be undone.")}
        />
        <label className="flex items-center gap-2 text-sm">
          At most
          <input type="number" name="dailyCap" min={1} max={50} defaultValue={props.dailyCap} required className={`${fieldClass} !w-24`} />
          per day (resets at midnight UTC)
        </label>
        <Switch name="allowAiEssays" defaultChecked={props.allowAiEssays} onChange={saveOnChange()} label="Allow AI-written answers" description="Each one still has to pass a second check." />
        <label className="flex flex-col gap-1 text-sm">
          Never submit to these companies or job boards (one per line, for example your current employer)
          <textarea name="blockedCompanies" rows={4} defaultValue={props.blockedCompanies.join("\n")} className={fieldClass} />
        </label>
        <p className="text-xs text-muted">Switches save themselves. The second check needs AI to be set up on this server; without it, nothing is submitted.</p>
        <details className="text-sm">
          <summary>Never submitted automatically</summary>
          <ul className="list-disc pl-5">
            {props.neverSubmitted.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
        <Button type="submit" disabled={pending} className="self-start">Save limit and list</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </FeatureCard>
  );
}
