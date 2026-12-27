import type { EeoDefaults } from "@/db/types";
import { normalizeLabel, normalizeOptionText } from "./form-field-mapping";

/**
 * Pure mapping of the user's saved EEO answers onto a page's voluntary self-identification questions. No I/O, no
 * logging. The values here are sensitive: callers must never log them (or anything derived from them).
 *
 * Never picks a "self describe" option. Questions the profile does not cover (transgender experience, sexual
 * orientation, free text) are left for the human.
 */

/** What the worker hands the filler once the user has consented: the saved answers, without the consent stamp. */
export type EeoAnswers = Omit<EeoDefaults, "consentedAt">;

export type EeoTopic = "gender" | "race" | "hispanic" | "veteran" | "disability";

/** Texts to try for one answer, most specific first. `decline` picks are matched by DECLINE_RE against real options. */
export interface EeoPick {
  candidates: string[];
  decline: boolean;
}

export type EeoPlan = { kind: "PICKS"; picks: EeoPick[]; declineIfNone: EeoPick | null } | { kind: "LEAVE" };

export const DECLINE_RE = /decline|prefer not|cho(o)?se not to|don.?t (wish|want)|do not (wish|want)|not to (say|answer|disclose)/i;

const DECLINE_PICK: EeoPick = {
  decline: true,
  candidates: [
    "I prefer not to say",
    "Decline To Self Identify",
    "I don't wish to answer",
    "I do not wish to answer",
    "Prefer not to say",
    "Decline to answer",
    "Choose not to disclose",
  ],
};

/** Which saved answer a question asks for. "other" (and anything about self-describing) is never answered. */
export function eeoTopic(label: string): EeoTopic | "other" {
  const n = normalizeLabel(label);
  if (/\b(transgender|sexual orientation|lgbt\w*|pronouns?|self describe)\b/.test(n)) return "other";
  if (/\bveteran\b/.test(n)) return "veteran";
  if (/\bdisabilit\w*\b/.test(n)) return "disability";
  if (/\b(hispanic|latino|latina|latinx)\b/.test(n) && !/\b(race|racial)\b/.test(n)) return "hispanic";
  if (/\b(race|racial|ethnic\w*)\b/.test(n)) return "race";
  if (/\b(gender|sex)\b/.test(n)) return "gender";
  return "other";
}

function genderPick(stored: string): EeoPick {
  const n = normalizeLabel(stored);
  if (/^(m|male|man|cis male|cisgender male)$/.test(n)) return { decline: false, candidates: ["Male", "Man"] };
  if (/^(f|female|woman|cis female|cisgender female)$/.test(n)) return { decline: false, candidates: ["Female", "Woman"] };
  if (/^(non binary|nonbinary|non-binary|enby)$/.test(n)) return { decline: false, candidates: ["Non-binary", "Nonbinary", "Non binary"] };
  return { decline: false, candidates: [stored] };
}

function veteranPick(stored: string): EeoPick {
  const n = normalizeLabel(stored);
  // Order matters: "not a protected veteran" also contains "protected veteran".
  if (/^(no|not a veteran|non veteran)$|\bnot a (protected )?veteran\b|\bnot (a )?protected\b|\bnon protected\b/.test(n)) {
    return { decline: false, candidates: ["I am not a protected veteran", "I am not a veteran", "No"] };
  }
  if (/\bveteran\b|^yes$/.test(n)) {
    return {
      decline: false,
      candidates: [
        "I identify as one or more of the classifications of a protected veteran",
        "I identify as one or more of the classifications of protected veterans",
        "I identify as one or more of the classifications",
        "I identify as one or more of the classifications of protected veteran",
        "Yes",
      ],
    };
  }
  return { decline: false, candidates: [stored] };
}

function disabilityPick(stored: string): EeoPick {
  const n = normalizeLabel(stored);
  if (/^no\b|\b(do not|dont|don t|not) have a disability\b|\bno disabilit/.test(n)) {
    return {
      decline: false,
      candidates: [
        "No, I don't have a disability",
        "No, I do not have a disability",
        "No, I Do Not Have A Disability And Have Not Had One In The Past",
        "I do not have a disability",
        "I don't have a disability",
        "No",
      ],
    };
  }
  if (/^yes\b|\bhave a disability\b|\bdisabled\b/.test(n)) {
    return {
      decline: false,
      candidates: [
        "Yes, I have a disability (or previously had a disability)",
        "Yes, I Have A Disability, Or Have Had One In The Past",
        "Yes, I have a disability",
        "I have a disability",
        "Yes",
      ],
    };
  }
  return { decline: false, candidates: [stored] };
}

/** Saved race names (the profile's list, plus common spellings) -> option texts, specific first. */
export function racePick(stored: string): EeoPick | null {
  const n = normalizeLabel(stored);
  const c = (...candidates: string[]): EeoPick => ({ decline: false, candidates });
  if (/\bsoutheast asian\b/.test(n)) return c("Southeast Asian");
  if (/\bsouth asian\b/.test(n)) return c("South Asian");
  if (/\beast asian\b/.test(n)) return c("East Asian");
  if (/^asian$/.test(n)) return c("Asian");
  if (/\bblack\b|\bafrican american\b/.test(n)) return c("Black/African American", "Black or African American", "Black");
  if (/\b(hispanic|latino|latina|latinx)\b/.test(n)) return c("Latinx", "Hispanic or Latino", "Hispanic/Latino", "Latino");
  if (/\bmiddle eastern\b/.test(n)) return c("Middle Eastern");
  if (/\b(american indian|alaska native|indigenous|aboriginal)\b/.test(n)) {
    return c("Indigenous/Aboriginal", "American Indian or Alaska Native", "American Indian or Alaskan Native");
  }
  if (/\b(pacific islander|native hawaiian)\b/.test(n)) {
    return c("Pacific Islander", "Native Hawaiian or Other Pacific Islander", "Native Hawaiian or Pacific Islander");
  }
  if (/\bwhite\b|\bcaucasian\b/.test(n)) return c("White", "White (Not Hispanic or Latino)");
  if (/\b(two or more|multiracial|multiethnic|multi racial)\b/.test(n)) return c("Multiracial/Multiethnic", "Two or More Races");
  return null;
}

/** How to answer a question: the options to try (in order), or LEAVE when the profile cannot or may not answer it. */
export function planEeo(label: string, eeo: EeoAnswers): EeoPlan {
  const topic = eeoTopic(label);
  const decline = (): EeoPlan => ({ kind: "PICKS", picks: [DECLINE_PICK], declineIfNone: null });
  const one = (pick: EeoPick): EeoPlan => ({ kind: "PICKS", picks: [pick], declineIfNone: null });
  switch (topic) {
    case "gender":
      return eeo.gender === "DECLINE" ? decline() : one(genderPick(eeo.gender));
    case "veteran":
      return eeo.veteranStatus === "DECLINE" ? decline() : one(veteranPick(eeo.veteranStatus));
    case "disability":
      return eeo.disabilityStatus === "DECLINE" ? decline() : one(disabilityPick(eeo.disabilityStatus));
    case "hispanic":
      return eeo.hispanicLatino === "DECLINE" ? decline() : one({ decline: false, candidates: [eeo.hispanicLatino ? "Yes" : "No"] });
    case "race": {
      if (eeo.raceEthnicity === "DECLINE" || eeo.raceEthnicity.length === 0) return decline();
      const picks = eeo.raceEthnicity.map((r) => racePick(r) ?? { decline: false, candidates: [r] });
      return { kind: "PICKS", picks, declineIfNone: DECLINE_PICK };
    }
    default:
      return { kind: "LEAVE" };
  }
}

/**
 * Picks one of `options` for `pick`: a decline pick takes the (first) decline-like option; otherwise each candidate in
 * order, as an exact normalized match or the only option that starts with it as whole words ("Indigenous/Aboriginal"
 * -> "Indigenous/Aboriginal (…)"). Null when nothing fits: no fuzzy overlap, so "I am a protected veteran" can never
 * land on "I am not a protected veteran".
 */
export function chooseEeoOption(options: readonly string[], pick: EeoPick): string | null {
  const usable = options.filter((o) => !/self.?describe/i.test(o));
  if (pick.decline) return usable.find((o) => DECLINE_RE.test(o)) ?? null;
  const norm = usable.map(normalizeOptionText);
  for (const cand of pick.candidates) {
    const w = normalizeOptionText(cand);
    if (!w) continue;
    const exact = norm.flatMap((n, i) => (n === w ? [i] : []));
    if (exact.length === 1) return usable[exact[0]] ?? null;
    if (exact.length > 1) continue;
    const prefixed = norm.flatMap((n, i) => (n.startsWith(`${w} `) ? [i] : []));
    if (prefixed.length === 1) return usable[prefixed[0]] ?? null;
  }
  return null;
}

/**
 * The page's own options to choose for a question, in order (race may give several), or null to leave it blank.
 * Races with no match at all fall back to the decline option.
 */
export function mapEeoOptions(label: string, eeo: EeoAnswers, options: readonly string[]): string[] | null {
  const plan = planEeo(label, eeo);
  if (plan.kind === "LEAVE") return null;
  const chosen: string[] = [];
  for (const pick of plan.picks) {
    const o = chooseEeoOption(options, pick);
    if (o !== null && !chosen.includes(o)) chosen.push(o);
  }
  if (chosen.length === 0 && plan.declineIfNone) {
    const d = chooseEeoOption(options, plan.declineIfNone);
    if (d !== null) chosen.push(d);
  }
  return chosen.length > 0 ? chosen : null;
}

/**
 * A race question whose list also carries ethnicity ("Hispanic or Latino" next to "White (Not Hispanic or Latino)", as
 * on Ashby). Returns undefined when the list is not of that shape (use mapEeoOptions), else the option to choose, or
 * null to leave it: every race option there also asserts "not Hispanic", which is never claimed for someone who
 * declined the ethnicity question.
 */
export function mapCombinedRaceOption(label: string, eeo: EeoAnswers, options: readonly string[]): string | null | undefined {
  if (eeoTopic(label) !== "race") return undefined;
  const hispanic = options.find((o) => /^(hispanic|latin)/.test(normalizeOptionText(o)));
  if (hispanic === undefined || !options.some((o) => /\bnot hispanic\b/.test(normalizeOptionText(o)))) return undefined;
  const races = eeo.raceEthnicity === "DECLINE" ? [] : eeo.raceEthnicity;
  const listedHispanic = races.some((r) => /\b(hispanic|latino|latina|latinx)\b/.test(normalizeLabel(r)));
  if (eeo.hispanicLatino === true) return hispanic;
  if (listedHispanic) return eeo.hispanicLatino === false ? null : hispanic;
  if (races.length === 0) return chooseEeoOption(options, DECLINE_PICK);
  if (eeo.hispanicLatino === "DECLINE") return null;
  const chosen = mapEeoOptions(label, eeo, options.filter((o) => o !== hispanic));
  if (!chosen) return null;
  if (chosen.length > 1) return options.find((o) => normalizeOptionText(o).startsWith("two or more races")) ?? null;
  return chosen[0] ?? null;
}

/**
 * For forms with ONE single-choice race list that also holds "Hispanic or Latino" (Lever): a Hispanic answer wins, then
 * several races mean "Two or More Races" (else decline). Null = no special case, use mapEeoOptions.
 */
export function chooseCombinedRace(eeo: EeoAnswers, options: readonly string[]): string | null {
  if (eeo.hispanicLatino === true) {
    const hispanic = chooseEeoOption(options, { decline: false, candidates: ["Hispanic or Latino", "Hispanic/Latino"] });
    if (hispanic !== null) return hispanic;
  }
  if (eeo.raceEthnicity !== "DECLINE" && eeo.raceEthnicity.length > 1) {
    return chooseEeoOption(options, { decline: false, candidates: ["Two or More Races"] }) ?? chooseEeoOption(options, DECLINE_PICK);
  }
  return null;
}
