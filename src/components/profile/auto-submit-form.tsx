"use client";

import { useActionState } from "react";
import { saveAutoSubmitAction, type AutoSubmitFormState } from "@/app/profile/auto-submit-actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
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
    <section aria-labelledby="auto-submit-title" className={`${cardClass} flex flex-col gap-4`}>
      <h2 id="auto-submit-title" className="text-lg font-semibold">Automatic submission</h2>
      <p className="rounded-[10px] bg-warn px-3 py-2.5 text-sm text-warn-ink">
        Applications submitted automatically can&apos;t be undone. ApplyOS only submits when every check passes; anything else is saved
        for you.
      </p>
      <form action={action} className="flex flex-col gap-3">
        <Switch name="enabled" defaultChecked={props.enabled} label="Submit applications automatically" />
        <label className="flex items-center gap-2 text-sm">
          At most
          <input type="number" name="dailyCap" min={1} max={50} defaultValue={props.dailyCap} required className={`${fieldClass} !w-24`} />
          per day (resets at midnight UTC)
        </label>
        <Switch name="allowAiEssays" defaultChecked={props.allowAiEssays} label="Allow AI-written answers" description="Each one still has to pass a second check." />
        <label className="flex flex-col gap-1 text-sm">
          Never submit to these companies or job boards (one per line, for example your current employer)
          <textarea name="blockedCompanies" rows={4} defaultValue={props.blockedCompanies.join("\n")} className={fieldClass} />
        </label>
        <p className="text-xs text-muted">The second check needs an AI provider key on the worker. Without one, nothing is submitted.</p>
        <details className="text-sm">
          <summary>Never submitted automatically</summary>
          <ul className="list-disc pl-5">
            {props.neverSubmitted.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
        <Button type="submit" variant="primary" disabled={pending} className="self-start">Save</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-link">Saved.</p> : null}
      </form>
    </section>
  );
}
