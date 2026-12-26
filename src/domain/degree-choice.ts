/**
 * A degree list that offers two degrees of one level ("Bachelor of Arts", "Bachelor of Science"). Pure. When the
 * profile says only the level, neither is a safe match: nobody but the user may say which.
 */
import { degreeHints, degreeName } from "./form-field-mapping";

const LEVELS = ["Bachelor", "Master", "Associate"] as const;
type Level = (typeof LEVELS)[number];

const levelIn = (text: string): Level | undefined => {
  const hint = degreeHints(text)?.[0] ?? "";
  return LEVELS.find((l) => hint.startsWith(l) && !hint.startsWith("Master of Business"));
};

const namedAt = (options: readonly string[], level: Level): number =>
  new Set(options.flatMap((o) => (levelIn(o) === level ? [degreeName(o) ?? []].flat() : []))).size;

/** A degree question whose list holds two different degrees of one level: never for a model or a matcher to choose. */
export function isOpenDegreeChoice(label: string, options: readonly string[] | undefined): boolean {
  return /\bdegree\b/i.test(label) && options !== undefined && LEVELS.some((l) => namedAt(options, l) > 1);
}

/** What to ask the user when their saved degree names only the level of two listed degrees; else null. */
export function degreeQuestion(label: string, saved: string | undefined, options: readonly string[] | undefined): string | null {
  if (!saved || degreeName(saved) || !options || !/\bdegree\b/i.test(label)) return null;
  const level = levelIn(saved);
  return level && namedAt(options, level) > 1 ? `Your profile says ${level}'s. Which one is it?` : null;
}
