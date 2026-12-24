"use client";

import { useActionState } from "react";
import { saveCoverSettingsAction } from "@/app/cover-letter/actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import type { CoverLetterSettings as Settings } from "@/domain/cover-letter";

export function CoverLetterSettings({ settings }: { settings: Settings }) {
  const [state, action, pending] = useActionState(saveCoverSettingsAction, {});
  return (
    <section aria-labelledby="cover-settings-title" className={`${cardClass} flex flex-col gap-4`}>
      <h2 id="cover-settings-title" className="text-[1.0625rem] font-semibold">Cover letters</h2>
      <form action={action} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-[0.9375rem] font-medium">
          Write one
          <select name="mode" defaultValue={settings.mode} className={fieldClass}>
            <option value="off">Never</option>
            <option value="when_required">When a form requires it</option>
            <option value="always_when_offered">Whenever a form offers it</option>
          </select>
        </label>
        <p className="text-xs text-muted">Your resume content (not your email, phone or address) is sent to the AI provider. A letter is used only after you approve it, unless you switch on the option below.</p>
        <Switch name="autoUse" defaultChecked={settings.autoUse} label="Use cover letters automatically when there are no findings" />
        <p className="rounded-[10px] bg-warn px-3 py-2.5 text-[0.8125rem] leading-normal text-warn-ink">
          Letters then go out without you reading them. The checks are patterns and can miss vague or wrong claims.
        </p>
        <Switch name="includeLinks" defaultChecked={settings.includeLinks} label="Add my portfolio and GitHub links" />
        <Switch name="includeContact" defaultChecked={settings.includeContact} label="Put my phone, email and city on the PDF" />
        <Button type="submit" disabled={pending} className="self-start">Save setting</Button>
        {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
        {state.message ? <p role="status" className="text-sm text-link">{state.message}</p> : null}
      </form>
    </section>
  );
}
