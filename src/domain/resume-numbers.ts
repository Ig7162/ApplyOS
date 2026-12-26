import { normalizeText } from "./resume-terms";

/** The numeric claims a piece of resume text makes. Pure. */

const VAGUE_RE = /\b(doubl(?:ed|ing)|tripl(?:ed|ing)|quadrupled|halved|dozens?|hundreds?|thousands?|millions?|billions?|tenfold)\b/gi;
// A multiplication sign written before its number ("×3", read as "x3") still makes a claim.
const NUMBER_RE = /(?:(?<![A-Za-z\d.,])|(?<=(?<![A-Za-z\d])x))(\d+(?:,\d{3})*(?:\.\d+)?)(\s*(?:%|per ?cent\b)|[kKmMbB](?![A-Za-z]))?/g;
const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };

const UNITS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const MULTIPLIERS: Record<string, number> = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
const WORD_VALUE = new Map<string, number>([
  ["zero", 0],
  ...[...UNITS, ...TEENS].map((w, i): [string, number] => [w, i + 1]),
  ...TENS.map((w, i): [string, number] => [w, (i + 2) * 10]),
]);
const SPELLED_RE = new RegExp(
  `\\b(${[...WORD_VALUE.keys()].join("|")})\\b(?:[- ](${UNITS.join("|")})\\b)?((?:[- ](?:hundred|thousand|million|billion)\\b)*)(?!\\.[a-z])`,
  "gi",
);

/** "three" -> "3", "twenty-five" -> "25", "two hundred" -> "200". A lone "one" stays a word: it is rarely a metric. */
function spelledToDigits(text: string): string {
  return text.replace(SPELLED_RE, (all: string, first: string, unit: string | undefined, scales: string) => {
    const base = WORD_VALUE.get(first.toLowerCase()) ?? 0;
    const compound = unit !== undefined && base >= 20;
    if (base === 1 && !scales) return all;
    const factor = (scales.match(/[a-z]+/gi) ?? []).reduce((f, w) => f * (MULTIPLIERS[w.toLowerCase()] ?? 1), 1);
    const value = (base + (compound ? (WORD_VALUE.get(unit.toLowerCase()) ?? 0) : 0)) * factor;
    return unit !== undefined && !compound ? `${value} ${unit}` : String(value);
  });
}

/** Comparable numeric claims: "20k" = "20,000" and "three" = "3", while "40%" and "40" differ. Digits inside names (S3, EC2) are skipped. */
export function numbersIn(text: string): string[] {
  const digits = spelledToDigits(normalizeText(text));
  const out: string[] = [];
  for (const m of digits.matchAll(NUMBER_RE)) {
    const suffix = (m[2] ?? "").trim().toLowerCase();
    const value = Number(m[1].replace(/,/g, "")) * (SCALE[suffix] ?? 1);
    out.push(suffix === "%" || suffix.startsWith("per") ? `${value}%` : String(value));
  }
  for (const m of digits.matchAll(VAGUE_RE)) out.push(m[1].toLowerCase());
  return out;
}

export const hasNumber = (text: string): boolean => numbersIn(text).length > 0;
