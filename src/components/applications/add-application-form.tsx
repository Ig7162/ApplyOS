"use client";

import { useActionState, useId, useRef, useState } from "react";
import { addApplicationAction, type QueueFormState } from "@/app/applications/actions";
import { detectBridgeSite, parseBridgeLink } from "@/domain/job-bridge";
import { BridgeFlow } from "./bridge-flow";

const field =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50";

interface Props {
  initialUrl?: string;
  initialCompany?: string;
  initialRole?: string;
}

export function AddApplicationForm({ initialUrl = "", initialCompany = "", initialRole = "" }: Props) {
  const [url, setUrl] = useState(initialUrl);
  const formRef = useRef<HTMLFormElement>(null);
  const formId = useId();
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
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-medium">Queue an application</h2>
      <label className="flex flex-col gap-1 text-sm">
        Job posting URL
        {/* A LinkedIn/Indeed link has no name, so it is never submitted to the server. */}
        <input
          form={formId}
          name={site ? undefined : "jobUrl"}
          type="url"
          required
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://boards.greenhouse.io/… or a LinkedIn / Indeed job link"
          className={field}
        />
        {!site && err.jobUrl ? <span role="alert" className="text-red-600">{err.jobUrl[0]}</span> : null}
      </label>
      {site ? (
        <BridgeFlow key={url} formId={formId} site={site} hints={hints} />
      ) : (
        <form id={formId} ref={formRef} action={action} className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              Company
              <input name="company" required maxLength={200} defaultValue={initialCompany} className={field} />
              {err.company ? <span role="alert" className="text-red-600">{err.company[0]}</span> : null}
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Role
              <input name="role" required maxLength={200} defaultValue={initialRole} className={field} />
              {err.role ? <span role="alert" className="text-red-600">{err.role[0]}</span> : null}
            </label>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={pending}
              className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black"
            >
              {pending ? "Queuing…" : "Queue it"}
            </button>
            {state.message ? <span role="status" className="text-sm text-zinc-600 dark:text-zinc-400">{state.message}</span> : null}
            {state.error ? <span role="alert" className="text-sm text-red-600">{state.error}</span> : null}
          </div>
        </form>
      )}
    </div>
  );
}
