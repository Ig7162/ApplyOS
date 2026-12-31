import { deleteLearnedAnswerAction, updateLearnedAnswerAction } from "@/app/profile/learned-actions";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { fieldClass as input } from "@/components/ui/field";
import { db } from "@/db";
import { listLearnedAnswers, type SavedAnswerRow } from "@/db/learned-answers";
import { isAboutOneJob } from "@/domain/learned-answers";


function Field({ answer }: { answer: SavedAnswerRow }) {
  const { kind, values, optionsSeen, label } = answer;
  const options = [...new Set([...optionsSeen, ...values])];
  if (kind === "checkboxes") {
    return (
      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">{label}</legend>
        {options.map((o) => (
          <label key={o} className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" name="value" value={o} defaultChecked={values.includes(o)} />
            {o}
          </label>
        ))}
      </fieldset>
    );
  }
  if (optionsSeen.length > 0 && values.length === 1) {
    return (
      <select name="value" aria-label={label} defaultValue={values[0]} className={input}>
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    );
  }
  return (
    <>
      {values.map((v, i) => (
        <input key={i} name="value" aria-label={label} defaultValue={v} maxLength={200} className={input} />
      ))}
    </>
  );
}

/** Server component. `userId` must come from verifySession(). */
export async function LearnedAnswers({ userId }: { userId: string }) {
  const answers = await listLearnedAnswers(db, userId);
  if (answers.length === 0) return <p className="p-4 text-sm text-muted">Nothing saved yet. Answers appear after you finish a run yourself.</p>;
  return (
    <ul className="flex flex-col divide-y divide-line">
      {answers.map((a) => (
        <li key={a.id} className="flex flex-col gap-2 px-4 py-3">
          <div>
            <p className="text-sm font-medium">{a.label}</p>
            <p className="text-xs text-muted">
              Used {a.timesUsed} {a.timesUsed === 1 ? "time" : "times"}
              {isAboutOneJob({ label: a.label, kind: a.kind, options: a.optionsSeen }) ? ". It's about one job, so it isn't used on other forms." : ""}
            </p>
          </div>
          <form key={a.updatedAt?.getTime()} action={updateLearnedAnswerAction} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="id" value={a.id} />
            <div className="min-w-0 flex-1 basis-48">
              <Field answer={a} />
            </div>
            <Button type="submit">Save</Button>
            <ConfirmButton formAction={deleteLearnedAnswerAction} message="Delete this saved answer? This cannot be undone." className={buttonClass("danger")}>Delete</ConfirmButton>
          </form>
        </li>
      ))}
    </ul>
  );
}
