"use client";

import { useActionState, useState } from "react";
import { setTailoringAction } from "@/app/resume-tailor/actions";
import { FeatureCard } from "@/components/ui/feature-card";
import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { Switch } from "@/components/ui/switch";

export function TailorSettings({ enabled, autoUse }: { enabled: boolean; autoUse: boolean }) {
  const [state, action] = useActionState(setTailoringAction, {});
  const [tailorOn, setTailorOn] = useState(enabled);
  const [auto, setAuto] = useState(autoUse);
  const save = saveOnChange();
  const saveAuto = saveOnChange("Use tailored resumes without reading them? One goes out unread when every number and technology in it is backed by your data, even if it has style notes.");
  return (
    <FeatureCard
      collapsible
      level={3}
      id="tailoring"
      title="Tailored resumes"
      status={!tailorOn ? "Off" : auto ? "On · used automatically, without you reading them" : "On · you approve each one"}
    >
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-4">
        <Switch
          name="tailorResume"
          defaultChecked={enabled}
          onChange={(e) => {
            setTailorOn(e.target.checked);
            save(e);
          }}
          label="Tailored resumes"
          description="Write a resume for each application."
        />
        <p className="text-xs text-muted">Your resume content (not your email or phone) is sent to the AI provider. Nothing tailored is uploaded until you approve it, unless you switch on the option below.</p>
        <div className="border-t border-line pt-4">
          <Switch
            name="autoUse"
            defaultChecked={autoUse}
            disabled={!tailorOn}
            onChange={(e) => {
              saveAuto(e);
              setAuto(e.target.checked);
            }}
            label="Tailor and use automatically"
          />
        </div>
        <p className="rounded-lg bg-warn px-3 py-2.5 text-[0.8125rem] leading-normal text-warn-ink">
          A tailored resume goes out without you reading it when every number and technology is backed by your data; style notes don&apos;t stop it. A bullet that fails a check keeps your original wording. The checks catch invented numbers and technologies, not vague claims.
        </p>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.message ? <p role="status" className="text-sm text-success-ink">{state.message}</p> : null}
      </form>
    </FeatureCard>
  );
}
