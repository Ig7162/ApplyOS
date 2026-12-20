"use client";

import { useActionState, useRef, useState } from "react";
import { createManualDraftAction } from "@/app/outreach/actions";
import type { OutreachActionState } from "@/app/outreach/messages";
import type { ApplicationOption } from "./generate-form";

const field =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50";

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
    <details open={defaultOpen} className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <summary className="cursor-pointer text-lg font-medium">Write one yourself</summary>
      <form ref={formRef} action={action} className="mt-3 flex flex-col gap-3">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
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
          {err.applicationId ? <span role="alert" className="text-red-600">{err.applicationId[0]}</span> : null}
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
          {err.recruiterName ? <span role="alert" className="text-red-600">{err.recruiterName[0]}</span> : null}
        </label>
        {channel === "EMAIL" ? (
          <>
            <label className="flex flex-col gap-1 text-sm">
              Recruiter email
              <input name="recruiterEmail" type="email" required className={field} />
              {err.recruiterEmail ? <span role="alert" className="text-red-600">{err.recruiterEmail[0]}</span> : null}
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Subject
              <input name="subject" required maxLength={200} className={field} />
              {err.subject ? <span role="alert" className="text-red-600">{err.subject[0]}</span> : null}
            </label>
          </>
        ) : (
          <label className="flex flex-col gap-1 text-sm">
            LinkedIn profile URL
            <input name="recruiterLinkedinUrl" type="url" required placeholder="https://www.linkedin.com/in/…" className={field} />
            {err.recruiterLinkedinUrl ? <span role="alert" className="text-red-600">{err.recruiterLinkedinUrl[0]}</span> : null}
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          Message
          <textarea name="message" required rows={7} maxLength={10000} className={field} />
          {err.message ? <span role="alert" className="text-red-600">{err.message[0]}</span> : null}
        </label>
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black"
          >
            {pending ? "Saving…" : "Save draft"}
          </button>
          {state.message ? <span role="status" className="text-sm text-zinc-600 dark:text-zinc-400">{state.message}</span> : null}
          {state.error ? <span role="alert" className="text-sm text-red-600">{state.error}</span> : null}
        </div>
      </form>
    </details>
  );
}
