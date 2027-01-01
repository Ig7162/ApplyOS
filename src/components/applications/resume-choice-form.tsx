"use client";

import { chooseResumeAction } from "@/app/applications/resume-actions";
import { fieldClass } from "@/components/ui/field";
import { saveOnChange } from "@/components/ui/settings-form";

export function ResumeChoiceForm({ applicationId, choice, options }: { applicationId: string; choice: string; options: readonly { id: string; label: string }[] }) {
  return (
    <form action={chooseResumeAction}>
      <input type="hidden" name="applicationId" value={applicationId} />
      <label className="flex flex-col gap-1 text-sm">
        Use
        <select key={choice} name="choice" defaultValue={choice} onChange={saveOnChange()} className={fieldClass}>
          <option value="">Pick for me</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </label>
    </form>
  );
}
