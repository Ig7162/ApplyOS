"use client";

import { useActionState, useRef } from "react";
import { addApplicationAction, type QueueFormState } from "@/app/applications/actions";

const field =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50";

export function AddApplicationForm() {
  const formRef = useRef<HTMLFormElement>(null);
  const [state, action, pending] = useActionState<QueueFormState, FormData>(async (prev, fd) => {
    const next = await addApplicationAction(prev, fd);
    if (next.ok) formRef.current?.reset();
    return next;
  }, {});
  const err = state.fieldErrors ?? {};
  return (
    <form ref={formRef} action={action} className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-medium">Queue an application</h2>
      <label className="flex flex-col gap-1 text-sm">
        Job posting URL
        <input name="jobUrl" type="url" required placeholder="https://boards.greenhouse.io/…" className={field} />
        {err.jobUrl ? <span role="alert" className="text-red-600">{err.jobUrl[0]}</span> : null}
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          Company
          <input name="company" required maxLength={200} className={field} />
          {err.company ? <span role="alert" className="text-red-600">{err.company[0]}</span> : null}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Role
          <input name="role" required maxLength={200} className={field} />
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
  );
}
