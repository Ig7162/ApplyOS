import { deleteLearnedAnswerAction, updateLearnedAnswerAction } from "@/app/profile/learned-actions";
import { db } from "@/db";
import { listLearnedAnswers, type SavedAnswerRow } from "@/db/learned-answers";

const input = "rounded border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700";
const button = "rounded border border-zinc-300 px-3 py-1 text-sm dark:border-zinc-700";

function Field({ answer }: { answer: SavedAnswerRow }) {
  const { kind, values, optionsSeen, label } = answer;
  const options = [...new Set([...optionsSeen, ...values])];
  if (kind === "checkboxes") {
    return (
      <fieldset className="flex flex-col gap-1">
        <legend className="sr-only">{label}</legend>
        {options.map((o) => (
          <label key={o} className="flex gap-2 text-sm">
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
  return (
    <section aria-labelledby="learned-title" className="flex flex-col gap-3">
      <h2 id="learned-title" className="text-lg font-semibold">Saved answers from your applications</h2>
      <p className="text-sm text-zinc-500">
        What you filled in yourself when a run needed you. The same question is answered this way next time.
      </p>
      {answers.length === 0 ? <p className="text-sm">Nothing saved yet.</p> : null}
      <ul className="flex flex-col gap-4">
        {answers.map((a) => (
          <li key={a.id} className="flex flex-col gap-2">
            <p className="text-sm font-medium">{a.label}</p>
            <p className="text-xs text-zinc-500">Used {a.timesUsed} {a.timesUsed === 1 ? "time" : "times"}</p>
            <form key={a.updatedAt?.getTime()} action={updateLearnedAnswerAction} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="id" value={a.id} />
              <Field answer={a} />
              <button type="submit" className={button}>Save</button>
              <button type="submit" formAction={deleteLearnedAnswerAction} className={button}>Delete</button>
            </form>
          </li>
        ))}
      </ul>
    </section>
  );
}
