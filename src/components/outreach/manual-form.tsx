"use client";

import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { useActionState, useRef, useState } from "react";
import { createManualDraftAction } from "@/app/outreach/actions";
import type { OutreachActionState } from "@/app/outreach/messages";
import type { ApplicationOption } from "./generate-form";

const field =
  fieldClass;

export function ManualDraftForm({ applications, defaultOpen }: { applications: ApplicationOption[]; defaultOpen: boolean }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [channel, setChannel] = useState<"EMAIL" | "LINKEDIN">("EMAIL");
  const [state, action, pending] = useActionState<OutreachActionState, FormData>(async (prev, fd) => {
    const next = await createManualDraftAction(prev, fd);
    if (next.ok) formRef.current?.reset();
    return next;
  }, {});
  const err = state.fieldErrors ?? {};

  return (
    <details open={defaultOpen} className="rounded-2xl border border-line bg-card p-5">
      <summary className="cursor-pointer text-lg font-semibold">Write one yourself</summary>
      <form ref={formRef} action={action} className="mt-3 flex flex-col gap-3">
        <p className="text-sm text-muted">
          Free, and nothing is sent to any AI service. It becomes a draft you review and approve like any other.
        </p>
        <label className="flex flex-col gap-1 text-sm">
          Application (optional)
          <select name="applicationId" defaultValue="" className={field}>
            <option value="">None</option>
            {applications.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
          {err.applicationId ? <span role="alert" className="text-danger-ink">{err.applicationId[0]}</span> : null}
        </label>
        <fieldset className="flex gap-4 text-sm">
          <legend className="sr-only">Channel</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="channel" value="EMAIL" checked={channel === "EMAIL"} onChange={() => setChannel("EMAIL")} />
            Email
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="channel" value="LINKEDIN" checked={channel === "LINKEDIN"} onChange={() => setChannel("LINKEDIN")} />
            LinkedIn message
          </label>
        </fieldset>
        <label className="flex flex-col gap-1 text-sm">
          Recruiter name
          <input name="recruiterName" required maxLength={200} className={field} />
          {err.recruiterName ? <span role="alert" className="text-danger-ink">{err.recruiterName[0]}</span> : null}
        </label>
        {channel === "EMAIL" ? (
          <>
            <label className="flex flex-col gap-1 text-sm">
              Recruiter email
              <input name="recruiterEmail" type="email" required className={field} />
              {err.recruiterEmail ? <span role="alert" className="text-danger-ink">{err.recruiterEmail[0]}</span> : null}
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Subject
              <input name="subject" required maxLength={200} className={field} />
              {err.subject ? <span role="alert" className="text-danger-ink">{err.subject[0]}</span> : null}
            </label>
          </>
        ) : (
          <label className="flex flex-col gap-1 text-sm">
            LinkedIn profile URL
            <input name="recruiterLinkedinUrl" type="url" required placeholder="https://www.linkedin.com/in/…" className={field} />
            {err.recruiterLinkedinUrl ? <span role="alert" className="text-danger-ink">{err.recruiterLinkedinUrl[0]}</span> : null}
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          Message
          <textarea name="message" required rows={7} maxLength={10000} className={field} />
          {err.message ? <span role="alert" className="text-danger-ink">{err.message[0]}</span> : null}
        </label>
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            className={buttonClass("primary")}
          >
            {pending ? "Saving…" : "Save draft"}
          </button>
          {state.message ? <span role="status" className="text-sm text-muted">{state.message}</span> : null}
          {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
        </div>
      </form>
    </details>
  );
}
