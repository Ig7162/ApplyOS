/**
 * Which option of a native select an answer means, judged on the list as it is right before writing. Pure. None = the
 * write is never tried.
 */
import { isNoAnswer } from "./empty-value";
import { chooseComboboxOption, degreeHints, degreeLevelOption, degreeName, type ComboboxMatch } from "./form-field-mapping";
import { exactOptionIndex } from "./learned-answers";
import { chooseSavedOption, type SavedChoiceKind } from "./saved-choice";
import { pickSavedAnswer, type PickSpec } from "./saved-answers";

export interface SelectWanted {
  alt?: readonly string[] | undefined;
  hints?: readonly string[] | undefined;
  match?: ComboboxMatch | undefined;
  pick?: PickSpec | undefined;
  choose?: SavedChoiceKind | undefined;
}

export function chooseSelectOption(label: string, texts: readonly string[], value: string, how: SelectWanted = {}): number | null {
  // "Nothing chosen" is never what an answer means.
  if (texts.some(isNoAnswer)) {
    const real = texts.map((t, i) => [t, i] as const).filter(([t]) => !isNoAnswer(t));
    const at = chooseSelectOption(label, real.map(([t]) => t), value, how);
    return at === null ? null : real[at]![1];
  }
  const exact = exactOptionIndex(texts, value);
  if (exact !== null) return exact;
  if (how.pick) return pickSavedAnswer(how.pick, texts);
  if (how.choose) return chooseSavedOption(how.choose, texts, value);
  const wanted = [value, ...(how.alt ?? [])];
  for (const target of wanted) {
    const at = exactOptionIndex(texts, target);
    if (at !== null) return at;
  }
  // A degree list: the named degree, or the one option of its level. Two of a level is the user's to say.
  if (/\bdegree\b/i.test(label)) {
    const saved = wanted.find((w) => degreeName(w)) ?? wanted.find((w) => degreeHints(w));
    if (saved) {
      const listed = degreeLevelOption(saved, texts);
      if (listed !== null) return texts.indexOf(listed);
      if (texts.some((t) => degreeHints(t))) return null;
    }
  }
  for (const target of wanted) {
    const at = chooseComboboxOption([...texts], target, [...(how.hints ?? [])], how.match ?? "exact");
    if (at !== null) return at;
  }
  return null;
}
