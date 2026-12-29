import { cardClass } from "@/components/ui/card";
import type { AnswerChange } from "@/domain/answer-changes";

export interface ChangesView {
  /** When the user last looked, in their own time. */
  when: string;
  changes: AnswerChange[];
  hidden: string[];
}

/** "Unchanged since you last looked", or each difference. The form is often filled again after it was read. */
export function ChangesNote({ view }: { view: ChangesView | null }) {
  if (!view) return null;
  const { when, changes, hidden } = view;
  const unseen = hidden.length > 0 ? <p className="text-xs text-muted">Not compared, because ApplyOS doesn&apos;t keep these answers: {hidden.join(", ")}.</p> : null;
  if (changes.length === 0) {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-sm"><span aria-hidden className="text-success-ink">✓ </span>Unchanged since you last looked, {when}.</p>
        {unseen}
      </div>
    );
  }
  return (
    <section aria-label="What changed" className={`${cardClass} flex flex-col gap-2 border-warn-solid/40 text-sm`}>
      <p className="font-medium text-warn-ink">{changes.length} {changes.length === 1 ? "answer" : "answers"} changed since you last looked, {when}</p>
      <ul className="flex flex-col divide-y divide-line">
        {changes.map((c, i) => (
          <li key={`${c.label}-${i}`} className="flex flex-col gap-1 py-2">
            <span className="break-words text-muted">{c.label}</span>
            {c.before === undefined ? <span className="text-xs text-muted">Was blank</span> : <span className="whitespace-pre-wrap break-words text-muted"><span className="text-xs">Was: </span>{c.before}</span>}
            {c.after === undefined ? <span className="text-xs text-warn-ink">Now blank</span> : <span className="whitespace-pre-wrap break-words"><span className="text-xs">Now: </span>{c.after}</span>}
          </li>
        ))}
      </ul>
      {unseen}
    </section>
  );
}
