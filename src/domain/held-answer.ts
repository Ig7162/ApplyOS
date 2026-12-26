/**
 * Does a field still hold what was written into it? Pure; shared by the self-check and the proof check. Holds personal
 * data while it runs: never log an argument.
 */
import { sameValue } from "./field-format";
import { normalizeOptionText } from "./form-field-mapping";

export interface Written {
  key: string;
  kind: string;
  /** What was written. Absent = only "is there something" can be checked (suggestions, ranked picks, files). */
  expected?: readonly string[] | undefined;
  /** The options offered when it was written. */
  options?: readonly string[] | undefined;
}

export interface Shown {
  filled: boolean;
  value?: string | readonly string[] | undefined;
  options?: readonly string[] | undefined;
}

const TEXT_KINDS: ReadonlySet<string> = new Set(["text", "textarea", "email", "tel", "url"]);
const CHOICE_KINDS: ReadonlySet<string> = new Set(["select", "radio", "yesno", "checkboxes"]);

export function holds(w: Written, now: Shown): boolean {
  if (!now.filled) return false;
  if (!w.expected || w.expected.length === 0) return true;
  const held = now.value === undefined ? [] : typeof now.value === "string" ? [now.value] : [...now.value];
  if (TEXT_KINDS.has(w.kind)) {
    const [wanted] = w.expected;
    return held.length !== 1 || wanted === undefined || sameValue(wanted, held[0] ?? "");
  }
  if (!CHOICE_KINDS.has(w.kind)) return true;
  const offeredThen = new Set((w.options ?? []).map(normalizeOptionText));
  const offeredNow = new Set((now.options ?? w.options ?? []).map(normalizeOptionText));
  const wanted = w.expected.map(normalizeOptionText).filter((v) => offeredThen.has(v));
  if (wanted.some((v) => !offeredNow.has(v))) return false;
  // A value that reads like none of the options cannot be judged (the page words its answer its own way).
  const chosen = held.map(normalizeOptionText).filter((v) => offeredNow.has(v));
  return chosen.length === 0 || wanted.every((v) => chosen.includes(v));
}
