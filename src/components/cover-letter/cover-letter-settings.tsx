"use client";

import { useActionState } from "react";
import { saveCoverSettingsAction } from "@/app/cover-letter/actions";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { saveOnChange, submitKeeping } from "@/components/ui/settings-form";
import { Switch } from "@/components/ui/switch";
import type { CoverLetterSettings as Settings } from "@/domain/cover-letter";

export function CoverLetterSettings({ settings }: { settings: Settings }) {
  const [state, action] = useActionState(saveCoverSettingsAction, {});
  return (
    <FeatureCard
      collapsible
      level={3}
      title="Cover letters"
      status={
        settings.mode === "off"
          ? "Never written"
          : `Written ${settings.mode === "when_required" ? "when a form requires one" : "whenever a form offers one"} · ${settings.autoUse ? "used without you reading them" : "you approve each one"}`
      }
    >
      <form action={action} onSubmit={submitKeeping(action)} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-[0.9375rem] font-medium">
          Write one
          <select name="mode" defaultValue={settings.mode} onChange={saveOnChange()} className={fieldClass}>
            <option value="off">Never</option>
            <option value="when_required">When a form requires it</option>
            <option value="always_when_offered">Whenever a form offers it</option>
          </select>
        </label>
        <p className="text-xs text-muted">Your resume content (not your email, phone or address) is sent to the AI provider. A letter is used only after you approve it, unless you switch on the option below.</p>
        <Switch name="autoUse" defaultChecked={settings.autoUse} onChange={saveOnChange("Use cover letters without reading them? They then go out on applications unread.")} label="Use cover letters automatically when there are no findings" />
        <p className="rounded-[10px] bg-warn px-3 py-2.5 text-[0.8125rem] leading-normal text-warn-ink">
          Letters then go out without you reading them. The checks are patterns and can miss vague or wrong claims.
        </p>
        <Switch name="includeLinks" defaultChecked={settings.includeLinks} onChange={saveOnChange()} label="Add my portfolio and GitHub links" />
        <Switch name="includeContact" defaultChecked={settings.includeContact} onChange={saveOnChange()} label="Put my phone, email and city on the PDF" />
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.message ? <p role="status" className="text-sm text-success-ink">{state.message}</p> : null}
      </form>
    </FeatureCard>
  );
}
