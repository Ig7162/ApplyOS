/**
 * When one answer may go to several applications, and what input they share. Pure. Used by the question deck
 * (question-deck.ts). Works on labels, kinds and option texts, never on values.
 */
import { aiBlockReason } from "./ai-answer";
import { isFollowUpLabel } from "./follow-up";
import { isCurrentEmployeeQuestion, isWorkModelQuestion } from "./form-field-mapping";
import type { InlineFix } from "./inline-fix";
import { exactOptionIndex, FOLLOW_UP_RE, NOT_REUSABLE_RE, PER_JOB_RE } from "./learned-answers";

const TEXT = new Set(["text", "textarea", "url"]);
const CHOICE = new Set(["select", "radio", "yesno", "combobox"]);
export const kindFamily = (kind: string): string => (TEXT.has(kind) ? "text" : CHOICE.has(kind) ? "choice" : kind);

/** The answer depends on the employer, the job or the question before it, so one answer must not go to several forms. */
export function dependsOnForm(labelKey: string, kind: string): boolean {
  if (isWorkModelQuestion(labelKey) || isCurrentEmployeeQuestion(labelKey)) return true;
  // "Do you meet all the requirements" is a different question for every job.
  if (aiBlockReason({ label: labelKey, kind: "text" }, { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true }) === "SELF_ASSESSMENT") return true;
  return NOT_REUSABLE_RE.test(labelKey) || FOLLOW_UP_RE.test(labelKey) || isFollowUpLabel(labelKey) || (TEXT.has(kind) && PER_JOB_RE.test(labelKey));
}

/** The shared input, or null when every form offers choices and they share none. */
export function sharedInput(fixes: readonly InlineFix[]): InlineFix | null {
  const choices = fixes.every((f) => f.input === "select" || f.input === "checklist");
  if (choices) {
    const [first, ...rest] = fixes;
    const options = first!.options.filter((o) => rest.every((f) => exactOptionIndex(f.options, o) !== null));
    return options.length > 0 ? { input: first!.input, options } : null;
  }
  const inputs = fixes.map((f) => f.input);
  const typed = (["url", "email", "tel", "date"] as const).find((i) => inputs.includes(i));
  return { input: typed ?? (inputs.every((i) => i === "textarea") ? "textarea" : "text"), options: [] };
}
