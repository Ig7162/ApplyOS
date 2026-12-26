"use client";

import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FeatureCard } from "@/components/ui/feature-card";
import { useActionState, useRef, useState } from "react";
import { generateOutreachAction } from "@/app/outreach/actions";
import type { OutreachActionState } from "@/app/outreach/messages";

export interface ApplicationOption {
  id: string;
  label: string;
}

const field =
  fieldClass;

export function GenerateDraftForm({
  applications,
  enabled,
  fetchEnabled,
  defaultOpen,
}: {
  applications: ApplicationOption[];
  enabled: boolean;
  fetchEnabled: boolean;
  defaultOpen: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [channel, setChannel] = useState<"EMAIL" | "LINKEDIN">("EMAIL");
  const [state, action, pending] = useActionState<OutreachActionState, FormData>(async (prev, fd) => {
    const next = await generateOutreachAction(prev, fd);
    if (next.ok) formRef.current?.reset();
    return next;
  }, {});
  const err = state.fieldErrors ?? {};
  const unavailable = !enabled || applications.length === 0;

  return (
    <FeatureCard collapsible defaultOpen={defaultOpen} title="Write a draft with AI" status={!enabled ? "Not set up on this server" : applications.length === 0 ? "Queue an application first" : "For a recruiter on one of your applications"}>
    <form ref={formRef} action={action} className="flex flex-col gap-3">
      {!enabled ? (
        <p className="text-sm text-muted">AI drafting is not set up on this server. You can still write one yourself, below.</p>
      ) : applications.length === 0 ? (
        <p className="text-sm text-muted">Queue an application first, then write a message to its recruiter.</p>
      ) : (
        <p className="text-sm text-muted">
          Your name, recent roles, skills and education, plus the company and role (and the job description, if you paste one), are sent to Anthropic to write the draft. Your email, phone and EEO answers are not.
        </p>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Application
        <select name="applicationId" required disabled={unavailable} className={field}>
          {applications.map((a) => (
            <option key={a.id} value={a.id}>{a.label}</option>
          ))}
        </select>
        {err.applicationId ? <span role="alert" className="text-danger-ink">{err.applicationId[0]}</span> : null}
      </label>
      <fieldset className="flex gap-4 text-sm" disabled={unavailable}>
        <legend className="sr-only">Channel</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="channel" value="EMAIL" checked={channel === "EMAIL"} onChange={() => setChannel("EMAIL")} />
          Email
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="channel" value="LINKEDIN" checked={channel === "LINKEDIN"} onChange={() => setChannel("LINKEDIN")} />
          LinkedIn note (300 characters)
        </label>
      </fieldset>
      <label className="flex flex-col gap-1 text-sm">
        Recruiter name
        <input name="recruiterName" required maxLength={200} disabled={unavailable} className={field} />
        {err.recruiterName ? <span role="alert" className="text-danger-ink">{err.recruiterName[0]}</span> : null}
      </label>
      {channel === "EMAIL" ? (
        <label className="flex flex-col gap-1 text-sm">
          Recruiter email
          <input name="recruiterEmail" type="email" required disabled={unavailable} className={field} />
          {err.recruiterEmail ? <span role="alert" className="text-danger-ink">{err.recruiterEmail[0]}</span> : null}
        </label>
      ) : (
        <label className="flex flex-col gap-1 text-sm">
          LinkedIn profile URL
          <input name="recruiterLinkedinUrl" type="url" required disabled={unavailable} placeholder="https://www.linkedin.com/in/…" className={field} />
          {err.recruiterLinkedinUrl ? <span role="alert" className="text-danger-ink">{err.recruiterLinkedinUrl[0]}</span> : null}
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        Job description (optional)
        <textarea
          name="postingText"
          rows={4}
          maxLength={50000}
          disabled={unavailable}
          placeholder="Paste it here, especially for LinkedIn or Indeed. A pasted description is used instead of reading the link."
          className={field}
        />
      </label>
      {fetchEnabled ? (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="fetchPosting" defaultChecked disabled={unavailable} className="mt-1" />
          <span>
            Read the job posting from its link. Only the job link is sent, to Jina Reader (r.jina.ai). LinkedIn and Indeed links are never read.
          </span>
        </label>
      ) : null}
      <label className="flex flex-col gap-1 text-sm">
        Anything to mention? (optional)
        <textarea name="note" rows={2} maxLength={500} disabled={unavailable} className={field} />
        {err.note ? <span role="alert" className="text-danger-ink">{err.note[0]}</span> : null}
      </label>
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending || unavailable}
          className={buttonClass("primary")}
        >
          {pending ? "Writing…" : "Write draft"}
        </button>
        {state.message ? <span role="status" className="text-sm text-muted">{state.message}</span> : null}
        {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
      </div>
    </form>
    </FeatureCard>
  );
}
