"use client";

import { useActionState } from "react";
import { saveAutoSubmitAction, type AutoSubmitFormState } from "@/app/profile/auto-submit-actions";

const input = "rounded border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700";

export function AutoSubmitForm(props: {
  enabled: boolean;
  dailyCap: number;
  allowAiEssays: boolean;
  blockedCompanies: string[];
  neverSubmitted: readonly string[];
}) {
  const [state, action, pending] = useActionState<AutoSubmitFormState, FormData>(saveAutoSubmitAction, {});
  return (
    <section aria-labelledby="auto-submit-title" className="flex flex-col gap-3">
      <h2 id="auto-submit-title" className="text-lg font-semibold">Automatic submission</h2>
      <p className="rounded border border-amber-400 p-3 text-sm">
        Applications submitted automatically can&apos;t be undone. ApplyOS only submits when every check passes; anything else is saved
        for you.
      </p>
      <form action={action} className="flex flex-col gap-3">
        <label className="flex gap-2 text-sm">
          <input type="checkbox" name="enabled" defaultChecked={props.enabled} />
          Submit applications automatically
        </label>
        <label className="flex items-center gap-2 text-sm">
          At most
          <input type="number" name="dailyCap" min={1} max={50} defaultValue={props.dailyCap} required className={`${input} w-20`} />
          per day (resets at midnight UTC)
        </label>
        <label className="flex gap-2 text-sm">
          <input type="checkbox" name="allowAiEssays" defaultChecked={props.allowAiEssays} />
          Allow AI-written answers (each one still has to pass a second check)
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Never submit to these companies or job boards (one per line, for example your current employer)
          <textarea name="blockedCompanies" rows={4} defaultValue={props.blockedCompanies.join("\n")} className={input} />
        </label>
        <p className="text-xs text-zinc-500">The second check needs an AI provider key on the worker. Without one, nothing is submitted.</p>
        <details className="text-sm">
          <summary>Never submitted automatically</summary>
          <ul className="list-disc pl-5">
            {props.neverSubmitted.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
        <button type="submit" disabled={pending} className="self-start rounded border border-zinc-300 px-3 py-1 text-sm dark:border-zinc-700">
          Save
        </button>
        {state.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}
        {state.ok ? <p role="status" className="text-sm text-green-700">Saved.</p> : null}
      </form>
    </section>
  );
}
