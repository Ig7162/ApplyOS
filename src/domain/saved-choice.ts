/**
 * Picks, from a form's own option texts, the one a saved answer (GPA, coding language, attestation, AI-tool use) stands
 * for. Pure. Null means no single clear option: the human chooses.
 */

import { chooseAffirmativeOption } from "./acknowledgments";
import { chooseAiUsage, chooseAttestation } from "./compliance-answers";

export type SavedChoiceKind = "gpa" | "codingLanguage" | "attestation" | "aiUsage" | "acknowledge" | "relocation";

export const MAX_GPA = 5;
const GPA_RE = /^\d(\.\d{1,2})?$/;

const SCALED_GPA_RE = /^(\d(?:\.\d{1,2})?)(?:\s*\/\s*([45](?:\.\d{1,2})?))?$/;

/** The plain number of "3.4", "3.4/4.0" or "3.40 / 4.00" (4.0 or 5.0 scales). Null when malformed or above the scale or 5.0. */
export function normalizeGpa(value: string): string | null {
  const match = SCALED_GPA_RE.exec(value.trim());
  const gpa = match?.[1];
  if (gpa === undefined) return null;
  const scale = match?.[2] === undefined ? MAX_GPA : Math.min(Number(match[2]), MAX_GPA);
  return Number(gpa) <= scale ? gpa : null;
}

const NUM = String.raw`(\d(?:\.\d{1,2})?)`;
const RANGE_RE = new RegExp(`^${NUM}\\s*(?:-|\u2013|\u2014|to)\\s*${NUM}$`);
const AT_LEAST_RE = new RegExp(`^(?:${NUM}\\s*(?:\\+|(?:or|and) (?:higher|above|greater|more))|(?:above|over|at least|greater than)\\s*${NUM})$`);
const BELOW_RE = new RegExp(`^(?:(?:below|under|less than)\\s*${NUM}|${NUM}\\s*(?:or|and) (?:below|lower|less))$`);

/** The lowest GPA an option covers when `gpa` falls in it, else null. */
function gpaFloor(option: string, gpa: number): number | null {
  const o = option.toLowerCase().replace(/\s+/g, " ").trim();
  if (GPA_RE.test(o)) return Number(o) === gpa ? gpa : null;
  const range = RANGE_RE.exec(o);
  if (range) {
    const [low, high] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b);
    return low !== undefined && high !== undefined && gpa >= low && gpa <= high ? low : null;
  }
  const atLeast = AT_LEAST_RE.exec(o);
  if (atLeast) {
    const low = Number(atLeast[1] ?? atLeast[2]);
    // "above 3.5" excludes 3.5 itself.
    const strict = /^(above|over|greater than)\b/.test(o);
    return (strict ? gpa > low : gpa >= low) ? low : null;
  }
  const below = BELOW_RE.exec(o);
  if (below) {
    const high = Number(below[1] ?? below[2]);
    return (below[1] !== undefined ? gpa < high : gpa <= high) ? 0 : null;
  }
  return null;
}

/** Ranges that share a boundary ("3.0-3.5", "3.5-4.0"): the higher one wins. */
function chooseGpa(options: readonly string[], value: string): number | null {
  const gpa = Number(value);
  const hits = options.flatMap((o, i) => {
    const floor = gpaFloor(o, gpa);
    return floor === null ? [] : [{ i, floor }];
  });
  const top = Math.max(...hits.map((h) => h.floor));
  const best = hits.filter((h) => h.floor === top);
  return best.length === 1 ? (best[0]?.i ?? null) : null;
}

/** Keeps "C", "C++" and "C#" apart, which plain option matching (punctuation dropped) does not. */
function languageWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/c\+\+/g, " cpp ")
    .replace(/c#/g, " csharp ")
    .replace(/\bgolang\b/g, "go")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const dropVersion = (words: string): string => words.replace(/( \d+)+$/, "");

/** Exact name first; else the only option holding the name as whole words ("Python" and "Python 3", either way). */
function chooseCodingLanguage(options: readonly string[], value: string): number | null {
  const wanted = languageWords(value);
  if (!wanted) return null;
  const words = options.map(languageWords);
  const tests: Array<(o: string) => boolean> = [
    (o) => o === wanted,
    (o) => ` ${o} `.includes(` ${wanted} `),
    (o) => o !== "" && o === dropVersion(wanted),
  ];
  for (const test of tests) {
    const hits = words.flatMap((o, i) => (test(o) ? [i] : []));
    if (hits.length > 0) return hits.length === 1 ? (hits[0] ?? null) : null;
  }
  return null;
}

const LIVES_THERE_RE = /\b(already|currently (live|located|reside|based)|local|i live)\b/;
/** "I live there or am willing to move", "No, but I am open to relocating": willing, whatever else it says. */
const WILLING_ANYWAY_RE = /\b(or|but)( i)?( am| im| would| will)?( be)? (willing|open|able|planning|happy) to (relocat\w*|move)\b/;

/** "Yes, I am open to relocation", "I'm willing to relocate", "No, I'm not open to ...": the one clear option. */
function chooseRelocation(options: readonly string[], yes: boolean): number | null {
  const words = options.map((o) => o.toLowerCase().replace(/['\u2019]/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim());
  const hits = words.flatMap((o, i) => {
    if (/\bno preference\b/.test(o)) return [];
    if (WILLING_ANYWAY_RE.test(o) && !/\b(not|unable|unwilling|cannot|cant|wont) (be )?(willing|open|able|planning)\b/.test(o)) return yes ? [i] : [];
    if (LIVES_THERE_RE.test(o)) return [];
    const negative = /^no\b|\b(not|unable|unwilling|cannot|cant|dont|wont)\b/.test(o);
    const positive = !negative && /^yes\b|^(?:(?:i (?:am|would|will|can)(?: be)?|im) )?(?:open|willing|able|happy)\b|^i (?:would|will|can) relocate\b/.test(o);
    return (yes ? positive : negative && !/\bbut (i am |im )?(willing|open)\b/.test(o)) ? [i] : [];
  });
  if (hits.length <= 1) return hits[0] ?? null;
  const moving = hits.filter((i) => /\b(relocat\w*|move|moving)\b/.test(words[i] ?? ""));
  return moving.length === 1 ? (moving[0] ?? null) : null;
}

export function chooseSavedOption(kind: SavedChoiceKind, options: readonly string[], value: string): number | null {
  switch (kind) {
    case "gpa":
      return chooseGpa(options, value);
    case "codingLanguage":
      return chooseCodingLanguage(options, value);
    case "attestation":
      return chooseAttestation(options, value === "Yes");
    case "aiUsage":
      return chooseAiUsage(options, value);
    case "acknowledge":
      return chooseAffirmativeOption(options);
    case "relocation":
      return chooseRelocation(options, value === "Yes");
  }
}
