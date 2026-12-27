"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { expediteDraftAction, type OutcomeFormState } from "@/app/applications/outcome-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";

export function NudgeForm({ applicationId }: { applicationId: string }) {
  const [state, action, pending] = useActionState<OutcomeFormState, FormData>(expediteDraftAction, {});
  const [channel, setChannel] = useState<"EMAIL" | "LINKEDIN">("EMAIL");
  return (
    <details>
      <summary className="flex min-h-11 cursor-pointer items-center text-link underline">Ask to speed up</summary>
      <form action={action} className="grid gap-3 pt-2 sm:grid-cols-3">
        <input type="hidden" name="applicationId" value={applicationId} />
        <label className="flex flex-col gap-1">
          Send by
          <select name="channel" value={channel} onChange={(e) => setChannel(e.target.value === "LINKEDIN" ? "LINKEDIN" : "EMAIL")} className={fieldClass}>
            <option value="EMAIL">Email</option>
            <option value="LINKEDIN">LinkedIn (you copy and send)</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          Their name
          <input type="text" name="recruiterName" required maxLength={200} className={fieldClass} />
        </label>
        {channel === "EMAIL" ? (
          <label className="flex flex-col gap-1">
            Their email
            <input type="email" name="recruiterEmail" required className={fieldClass} />
          </label>
        ) : (
          <label className="flex flex-col gap-1">
            Their LinkedIn profile link
            <input type="url" name="recruiterLinkedinUrl" required className={fieldClass} />
          </label>
        )}
        <Button type="submit" variant="primary" disabled={pending} className="sm:justify-self-start">{pending ? "Saving…" : "Create draft"}</Button>
      </form>
      {state.message ? <p role="status" className="pt-2 text-muted">{state.message} <Link href="/outreach" className="text-link underline">Open Outreach</Link></p> : null}
      {state.error ? <p role="alert" className="pt-2 text-danger-ink">{state.error}</p> : null}
    </details>
  );
}
