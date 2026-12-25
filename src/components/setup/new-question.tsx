"use client";

import { useActionState } from "react";
import { saveNewQuestionAction, type SetupFormState } from "@/app/setup/actions";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { NewQuestion } from "@/domain/setup-overview";

export function NewQuestionRow({ question }: { question: NewQuestion }) {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(saveNewQuestionAction, {});
  const id = `new-${question.id}`;
  return (
    <li className="flex flex-col gap-2 py-3">
      <p id={id} className="break-words text-sm font-medium">{question.label}</p>
      {question.answerable ? (
        <form action={action} className="flex flex-col gap-1.5">
          <input type="hidden" name="id" value={question.id} />
          <div className="flex gap-2">
            {question.options.length > 0 ? (
              <select name="value" aria-labelledby={id} defaultValue="" className={fieldClass}>
                <option value="">Choose</option>
                {question.options.map((o, i) => <option key={`${i}-${o}`} value={o}>{o}</option>)}
              </select>
            ) : (
              <input key={state.typed ?? ""} name="value" aria-labelledby={id} maxLength={200} defaultValue={state.typed ?? ""} className={fieldClass} />
            )}
            <button type="submit" disabled={pending} className={buttonClass("secondary", "shrink-0")}>Save</button>
          </div>
          {state.error ? <p role="alert" className="text-[0.8125rem] text-danger-ink">{state.error}</p> : null}
        </form>
      ) : (
        <p className="text-[0.8125rem] text-muted">You answer this one on the form.</p>
      )}
    </li>
  );
}
