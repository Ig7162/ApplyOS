import Link from "next/link";
import { saveTopAnswersAction } from "@/app/review/questions/actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { fixableOnce, type TopQuestion } from "@/domain/handoff-killer";

const stopped = (q: TopQuestion) => `Stopped ${q.applicationIds.length === 1 ? "1 application" : `${q.applicationIds.length} applications`}`;

function AnswerInput({ q }: { q: Extract<TopQuestion, { mode: "answer" }> }) {
  const name = `a:${q.key}`;
  if (q.kind === "checkboxes" && q.options.length > 0) {
    return (
      <div className="flex flex-col">
        {q.options.map((o) => (
          <label key={o} className="tap flex items-center gap-2 text-sm">
            <input type="checkbox" name={name} value={o} /> {o}
          </label>
        ))}
      </div>
    );
  }
  const choices = q.options.length > 0 ? q.options : q.yesNo ? ["Yes", "No"] : null;
  return choices ? (
    <select name={name} aria-label={q.label} defaultValue="" className={fieldClass}>
      <option value="">Choose</option>
      {choices.map((o) => (
        <option key={o} value={o}>{o}</option>
      ))}
    </select>
  ) : (
    <input name={name} aria-label={q.label} maxLength={200} autoComplete="off" className={fieldClass} />
  );
}

export function TopQuestionsForm({ questions }: { questions: readonly TopQuestion[] }) {
  const once = fixableOnce(questions);
  const yourself = questions.flatMap((q) => (q.mode === "yourself" ? [q] : []));
  const canSave = once.some((q) => q.mode === "answer");
  if (questions.length === 0) return <p className="text-sm text-muted">No questions are stopping your runs right now.</p>;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {once.length > 0 ? (
        // "Save all" is the first submit button, so Enter saves everything typed.
        <form action={saveTopAnswersAction} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-sans text-sm font-semibold">Answer once</h2>
            {canSave ? <Button type="submit" variant="primary">Save all</Button> : null}
          </div>
          <div className="divide-y divide-line rounded-xl border border-line bg-card px-4">
          {once.map((q) => (
            <section key={q.key} className="flex flex-col gap-2 py-4">
              <p className="font-medium">{q.label}</p>
              <p className="text-sm text-muted">{stopped(q)}</p>
              {q.mode === "answer" ? (
                <>
                  <AnswerInput q={q} />
                  <Button type="submit" variant="ghost" name="only" value={q.key} className="self-start">Save just this</Button>
                </>
              ) : q.mode === "profile" ? (
                <Link href={q.fix.href} className="tap self-start text-sm font-medium text-link underline">
                  Fix in profile: {q.fix.field}
                </Link>
              ) : null}
            </section>
          ))}
          </div>
        </form>
      ) : null}
      {yourself.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-sans text-sm font-semibold">You&apos;ll keep doing these yourself</h2>
          <ul className="divide-y divide-line rounded-xl border border-line bg-card px-4">
            {yourself.map((q) => (
              <li key={q.key} className="py-3">
                <p className="font-medium">{q.label}</p>
                <p className="text-sm text-muted">{q.reason}. {stopped(q)}.</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
