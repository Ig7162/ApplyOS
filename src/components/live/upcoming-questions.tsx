import { saveUpcomingAnswersAction } from "@/app/applications/upcoming-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { ForecastQuestion } from "@/domain/question-forecast";

/** The body of "Questions coming up". The caller supplies the heading and only passes the owner's forecast. */
export function UpcomingQuestions({ applicationId, questions }: { applicationId: string; questions: readonly ForecastQuestion[] }) {
  const answerable = questions.filter((q) => q.answerable);
  const manual = questions.filter((q) => !q.answerable);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">
        Forms on this site have asked you these before. Answer now and a later page can fill them in. Leave any you are unsure of blank.
      </p>
      {answerable.length > 0 ? (
        <form action={saveUpcomingAnswersAction} className="flex flex-col gap-3">
          <input type="hidden" name="applicationId" value={applicationId} />
          {answerable.map((q) => (
            <label key={q.labelKey} className="flex flex-col gap-1 text-sm font-medium">
              {q.label}
              <input type="hidden" name="labelKey" value={q.labelKey} />
              {q.kind === "yesno" ? (
                <select name="value" defaultValue="" className={fieldClass}>
                  <option value="">Choose</option>
                  <option value="Yes">Yes</option>
                  <option value="No">No</option>
                </select>
              ) : (
                <input name="value" maxLength={200} autoComplete="off" className={fieldClass} />
              )}
            </label>
          ))}
          <p className="text-xs text-muted">For a list or multiple choice question, type the option exactly as the form words it.</p>
          <Button type="submit" className="self-start">Save answers</Button>
        </form>
      ) : null}
      {manual.length > 0 ? (
        <div className="text-sm">
          <p className="font-medium">You&apos;ll need to do these yourself</p>
          <ul className="list-disc pl-5 text-muted">
            {manual.map((q) => (
              <li key={q.labelKey}>{q.label}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
