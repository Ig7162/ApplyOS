"use client";

import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { useActionState, useId, useRef, useState } from "react";
import { addApplicationAction, type QueueFormState } from "@/app/applications/actions";
import { detectBridgeSite, parseBridgeLink } from "@/domain/job-bridge";
import { BridgeFlow } from "./bridge-flow";

const field =
  fieldClass;

interface Props {
  initialUrl?: string;
  initialCompany?: string;
  initialRole?: string;
  /** Overnight batch mode is on. */
  overnight?: boolean;
  /** One paste bar; company and role appear once there is a link. */
  compact?: boolean;
}

export function AddApplicationForm({ initialUrl = "", initialCompany = "", initialRole = "", overnight = false, compact = false }: Props) {
  const [url, setUrl] = useState(initialUrl);
  const formRef = useRef<HTMLFormElement>(null);
  const formId = useId();
  const [doItNow, setDoItNow] = useState(true);
  const [state, action, pending] = useActionState<QueueFormState, FormData>(async (prev, fd) => {
    const next = await addApplicationAction(prev, fd);
    if (next.ok) {
      formRef.current?.reset();
      setUrl("");
    }
    return next;
  }, {});
  const err = state.fieldErrors ?? {};
  const site = detectBridgeSite(url);
  const linkHints = parseBridgeLink(url);
  const hints = { company: linkHints.company || initialCompany, title: linkHints.title || initialRole };
  const detailed = !compact || url.trim() !== "";
  const submit = (
    <button type="submit" form={formId} disabled={pending} className={buttonClass("primary", "shrink-0")}>
      {pending ? "Queuing…" : compact && doItNow ? "Apply now" : "Queue it"}
    </button>
  );
  return (
    <div className={compact ? "flex flex-col gap-2" : "flex flex-col gap-3 rounded-xl border border-line bg-card p-4 sm:p-5"}>
      {compact ? <h2 className="sr-only">Queue an application</h2> : <h2 className="text-base font-semibold">Queue an application</h2>}
      <div className={compact ? "flex gap-2" : "flex flex-col"}>
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          <span className={compact ? "sr-only" : ""}>Job posting URL</span>
          {/* A LinkedIn/Indeed link has no name, so it is never submitted to the server. */}
          <input
            form={formId}
            name={site ? undefined : "jobUrl"}
            type="url"
            required
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={compact ? "Paste a job link" : "https://boards.greenhouse.io/… or a LinkedIn / Indeed job link"}
            className={field}
          />
          {!site && err.jobUrl ? <span role="alert" className="text-danger-ink">{err.jobUrl[0]}</span> : null}
        </label>
        {compact && !site ? submit : null}
      </div>
      <label className="flex min-h-11 items-center gap-3 text-[0.8125rem]">
        <input type="checkbox" checked={doItNow} onChange={(e) => setDoItNow(e.target.checked)} className="h-5 w-5" />
        <span>Do it now <span className="text-muted">(goes first, and tells you when it&apos;s filled)</span></span>
      </label>
      {site ? (
        <BridgeFlow key={url} formId={formId} site={site} hints={hints} doItNow={doItNow} />
      ) : (
        <form id={formId} ref={formRef} action={action} className="flex flex-col gap-3">
          {doItNow ? <input type="hidden" name="doItNow" value="yes" /> : null}
          {detailed ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm">
                Company
                <input name="company" required maxLength={200} defaultValue={initialCompany} className={field} />
                {err.company ? <span role="alert" className="text-danger-ink">{err.company[0]}</span> : null}
              </label>
              <label className="flex flex-col gap-1 text-sm">
                Role
                <input name="role" required maxLength={200} defaultValue={initialRole} className={field} />
                {err.role ? <span role="alert" className="text-danger-ink">{err.role[0]}</span> : null}
              </label>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-3 empty:hidden">
            {compact ? null : submit}
            {overnight && detailed ? (
              <button type="submit" name="intent" value="tonight" disabled={pending} className={buttonClass("secondary")}>
                Queue for tonight
              </button>
            ) : null}
            {state.message ? <span role="status" className="text-sm text-muted">{state.message}</span> : null}
            {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
          </div>
        </form>
      )}
    </div>
  );
}
