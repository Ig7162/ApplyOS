"use client";

import { useActionState } from "react";
import { checkKeywordsAction, type KeywordState } from "@/app/ats-mirror/actions";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { PostingChoice } from "@/db/ats-mirror";

function Words({ title, note, words, chip }: { title: string; note: string; words: string[]; chip: string }) {
  if (words.length === 0) return null;
  return (
    <div>
      <h3 className="text-sm font-semibold">
        {title} ({words.length})
      </h3>
      <p className="text-sm text-muted">{note}</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {words.map((w) => (
          <li key={w} className={`rounded-full px-3 py-1 text-xs font-medium ${chip}`}>
            {w}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function KeywordForm({ source, choices }: { source: string; choices: PostingChoice[] }) {
  const [state, action, pending] = useActionState<KeywordState, FormData>(checkKeywordsAction, {});
  const r = state.result;
  return (
    <div className="flex flex-col gap-4">
      <form action={action} className="flex flex-col gap-3">
        <input type="hidden" name="source" value={source} />
        {choices.length > 0 ? (
          <label className="flex flex-col gap-1 text-sm font-medium">
            Application
            <select name="applicationId" className={fieldClass} defaultValue="">
              <option value="">None (paste below)</option>
              {choices.map((c) => (
                <option key={c.applicationId} value={c.applicationId}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className="flex flex-col gap-1 text-sm font-medium">
          Or paste a job posting
          <textarea name="posting" rows={5} maxLength={20000} className={fieldClass} />
        </label>
        <button type="submit" disabled={pending} className={buttonClass("primary", "self-start")}>
          {pending ? "Checking..." : "Check keywords"}
        </button>
      </form>
      <div aria-live="polite" className="flex flex-col gap-4">
        {state.error ? <p className="text-sm text-danger-ink">{state.error}</p> : null}
        {r ? (
          <>
            <Words title="In your resume" note="The parsed text contains these." words={r.found} chip="bg-teal-badge text-teal-badge-ink" />
            <Words title="Only implied" note="A literal keyword search may miss these. If you have really used one, you could name it." words={r.implied} chip="bg-warn text-warn-ink" />
            <Words title="Gaps" note="The posting asks for these and your resume does not show them. Leave a gap rather than claim something you have not done." words={r.missing} chip="bg-neutral-badge text-neutral-badge-ink" />
          </>
        ) : null}
      </div>
    </div>
  );
}
