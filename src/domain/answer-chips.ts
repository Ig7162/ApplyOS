/**
 * One-tap suggestions on the question deck, and the number keys. Pure. A chip only ever holds something the user typed
 * or saved before (never a model's words), and where the form has choices only one of them. Nothing for EEO, private
 * screening, address or otherwise unlearnable questions. A tap fills the box; Save still confirms.
 */
import { DEMOGRAPHIC_RE } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { homeAddressPart, isPostalCodeLabel } from "./home-address";
import type { InlineFix } from "./inline-fix";
import { askKey, compatible, exactOptionIndex, isLearnableQuestion, type LearnedAnswer } from "./learned-answers";
import { isPrivateScreeningLabel } from "./saved-screening";

export const CHIPS_MAX = 3;

export interface ChipCard {
  input: InlineFix["input"];
  options: readonly string[];
  /** Every wording on the card. */
  questions: ReadonlyArray<{ label: string; kind: string }>;
  /** What the profile or /setup holds where this answer belongs. */
  profileValue: string | null;
}

const safe = (q: { label: string; kind: string }): boolean =>
  isLearnableQuestion({ label: q.label, kind: q.kind }) && !isPrivateScreeningLabel(q.label) && !isEeoLabel(q.label) &&
  !DEMOGRAPHIC_RE.test(normalizeLabel(q.label)) && homeAddressPart(q.label) === null && !isPostalCodeLabel(q.label);

export function answerChips(card: ChipCard, saved: ReadonlyArray<Pick<LearnedAnswer, "labelKey" | "kind" | "values">>): string[] {
  if (card.input === "checklist" || card.questions.length === 0 || !card.questions.every(safe)) return [];
  const asked = card.questions.map((q) => ({ key: askKey(normalizeLabel(q.label)), kind: q.kind }));
  const typed = saved.filter((s) => s.values.length === 1 && asked.some((q) => q.key === askKey(s.labelKey) && compatible(s.kind, q.kind)));
  const out: string[] = [];
  for (const value of [...typed.map((s) => s.values[0]!), ...(card.profileValue ? [card.profileValue] : [])]) {
    const own = card.input === "select" ? card.options[exactOptionIndex(card.options, value) ?? -1] : value;
    if (own !== undefined && own.trim() !== "" && !out.includes(own)) out.push(own);
  }
  return out.slice(0, CHIPS_MAX);
}

/** What the key 1 to 9 stands for: the choice written that way, else the one in that place. */
export function numberPick(key: string, options: readonly string[]): string | null {
  if (!/^[1-9]$/.test(key)) return null;
  return options.find((o) => o.trim() === key) ?? options[Number(key) - 1] ?? null;
}

/** A key hint beside choices that are themselves numbers would only confuse. */
export const showsNumbers = (options: readonly string[]): boolean => !options.some((o) => /^\s*\d/.test(o));
