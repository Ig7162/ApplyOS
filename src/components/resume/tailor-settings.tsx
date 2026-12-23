"use client";

import { useActionState, useState } from "react";
import { setTailoringAction } from "@/app/resume-tailor/actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";

export function TailorSettings({ enabled, autoUse }: { enabled: boolean; autoUse: boolean }) {
  const [state, action, pending] = useActionState(setTailoringAction, {});
  const [tailorOn, setTailorOn] = useState(enabled);
  return (
    <section aria-labelledby="tailoring-title" className={`${cardClass} flex flex-col gap-4`}>
      <h2 id="tailoring-title" className="text-[1.0625rem] font-semibold">Tailoring</h2>
      <form action={action} className="flex flex-col gap-4">
        <Switch
          name="tailorResume"
          defaultChecked={enabled}
          onChange={(e) => setTailorOn(e.target.checked)}
          label="Tailored resumes"
          description="Write a resume for each application."
        />
        <p className="text-xs text-muted">Your resume content (not your email or phone) is sent to the AI provider. Nothing tailored is uploaded until you approve it, unless you switch on the option below.</p>
        <div className="border-t border-line pt-4">
          <Switch name="autoUse" defaultChecked={autoUse} disabled={!tailorOn} label="Tailor and use automatically" />
        </div>
        <p className="rounded-[10px] bg-warn px-3 py-2.5 text-[0.8125rem] leading-normal text-warn-ink">
          Resumes go out without you reading them first. The checks catch invented numbers and technologies, not vague claims.
        </p>
        <Button type="submit" disabled={pending} className="self-start">Save setting</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.message ? <p role="status" className="text-sm text-link">{state.message}</p> : null}
      </form>
    </section>
  );
}
