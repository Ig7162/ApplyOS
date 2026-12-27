/**
 * Compliance attestations (government ties, conflicts of interest, leadership referral) and the AI-tool habit question.
 * Pure. Answered only from what the user saved; the model never answers them.
 */

export type ComplianceTopic =
  | "governmentOfficial"
  | "relativeOfGovernmentOfficial"
  | "anyGovernmentTie"
  | "conflictOfInterest"
  | "referredBySeniorLeader"
  | "aiToolsUsage";

export const AI_USAGE_LEVELS = ["none", "occasionally", "regularly", "daily", "builds"] as const;
export type AiUsageLevel = (typeof AI_USAGE_LEVELS)[number];

/** All regexes here run on a normalized label: lowercase words separated by single spaces. */
const OFFICIAL_RE = /\b(government|public|foreign) (or (government|public) )?officials?\b/;
const RELATIVE_RE = /\b(relatives?|family members?|immediate family|related to)\b/;
const SELF_OR_RELATIVE_RE = /\b(are|have|were) you( ever been)? or (is |are |has |have )?(any |a |an |any of )?(of )?(your )?(close )?(relatives?|family members?|immediate family)\b|\bdo you or (a|any)\b/;
const REFERRAL_RE = /\breferred\b.*\b(senior (leader\w*|executive\w*|management)|executive|decision maker)\b/;
const CONFLICT_RE = /\bconflicts? of interest\b/;
const INTEREST_RE = /\b(financial interest|ownership (interest|stake))\b|\b(hold|have) (a |any )?(role|position)\b.*\b(competitor|customer|vendor|supplier)s?\b/;
const INTEREST_PARTY_RE = /\b(you|relatives?|family|competitor\w*|customers?|vendors?|suppliers?)\b/;
const AI_USAGE_RE =
  /\b(how|how often|how frequently) (do |would )?(you )?(currently |typically )?(use|using|used) (generative )?(ai|artificial intelligence|llms?)\b|\b(describes?|frequency of)\b.*\b(your (use|usage) of (generative )?ai|your ai (tool )?(use|usage))\b|\bhow (often|frequently)\b.*\bai tools?\b/;
/** The question asserts the negative ("confirm you are not ..."): Yes would mean the opposite, so the human answers. */
const REVERSED_RE = /\b(you|i) (are|am|were|have|do) (not|never|no)\b/;

/** Which saved answer a label asks for; null when none does (or the wording is reversed or bundles two topics). */
export function classifyComplianceQuestion(n: string): ComplianceTopic | null {
  if (AI_USAGE_RE.test(n)) return "aiToolsUsage";
  if (REVERSED_RE.test(n)) return null;
  const official = OFFICIAL_RE.test(n);
  const referral = REFERRAL_RE.test(n);
  const conflict = CONFLICT_RE.test(n) || (INTEREST_RE.test(n) && INTEREST_PARTY_RE.test(n));
  if ([official, referral, conflict].filter(Boolean).length > 1) return null;
  if (referral) return "referredBySeniorLeader";
  if (conflict) return "conflictOfInterest";
  if (!official) return null;
  if (SELF_OR_RELATIVE_RE.test(n)) return "anyGovernmentTie";
  return RELATIVE_RE.test(n) ? "relativeOfGovernmentOfficial" : "governmentOfficial";
}

/** Wider than the classifier: anything on these topics stays away from the model. */
const TOPIC_RE =
  /\b(government (official|employee)s?|public officials?|financial interest|conflicts? of interest|senior leader\w*|decision makers?|competitors?)\b|\b(use|using|usage of) (generative )?(ai|artificial intelligence) tools?\b|\bai (tool )?usage\b/;

export function isComplianceTopic(n: string): boolean {
  return TOPIC_RE.test(n) || classifyComplianceQuestion(n) !== null;
}

const words = (text: string): string =>
  text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

const UNSURE_RE = /\b(prefer not|choose not|not sure|unsure|don t know|do not know|decline|no preference)\b/;
const NEGATIVE_RE = /^(no|none|never|neither)\b|^i (am|m|have|was|do|did) (not|never|no)\b|^i (don t|haven t|wasn t|didn t)\b|^i never\b/;
const AFFIRMATIVE_RE = /^(yes|i am|i m|i have|i was|i do|i did|i currently|i hold)\b/;

const only = (hits: number[]): number | null => (hits.length === 1 ? (hits[0] ?? null) : null);

/** The single option that says yes (or no), by its opening words ("No, I am not ...", "I am not ..."). */
export function chooseAttestation(options: readonly string[], yes: boolean): number | null {
  return only(
    options.flatMap((option, i) => {
      const o = words(option);
      if (UNSURE_RE.test(o)) return [];
      const negative = NEGATIVE_RE.test(o);
      return (yes ? !negative && AFFIRMATIVE_RE.test(o) : negative) ? [i] : [];
    }),
  );
}

const NEVER_RE = /\b(never|don t|do not|not (currently )?us(e|ed|ing))\b/;
const LEVEL_RE: Record<Exclude<AiUsageLevel, "none">, RegExp> = {
  occasionally: /\b(occasional(ly)?|sometimes|experiment\w*)\b/,
  regularly: /\b(regularly|weekly|several times(?! (a|per) (day|month|year)))\b/,
  daily: /\b(daily|every ?day|core part|times (a|per) day)\b/,
  // Building with AI: "I design or automate workflows with AI tools (e.g., building agents, integrating AI…)" (Coinbase).
  builds: /\b(design\w*|automat\w*|build(s|ing)? (agents?|tools?|with)|integrat\w*)\b/,
};

function usageLevels(option: string): AiUsageLevel[] {
  const o = words(option);
  if (NEVER_RE.test(o)) return ["none"];
  return (["occasionally", "regularly", "daily", "builds"] as const).filter((level) => LEVEL_RE[level].test(o));
}

/** When a form has no option for the saved level, the nearest lower one that it does offer. */
const FALLBACK: Partial<Record<AiUsageLevel, AiUsageLevel>> = { builds: "daily", daily: "regularly" };

/** The one option for the saved level; an option fitting two levels makes it the human's call. */
export function chooseAiUsage(options: readonly string[], level: string): number | null {
  let current: string | undefined = level;
  for (let guard = 0; current !== undefined && guard < 4; guard++) {
    const wanted: string = current;
    const hits = options.flatMap((o, i) => {
      const levels = usageLevels(o);
      return levels.some((l) => l === wanted) ? [{ i, clear: levels.length === 1 }] : [];
    });
    if (hits.length === 1 && hits[0]?.clear) return hits[0].i;
    if (hits.length > 1) return null;
    current = FALLBACK[wanted as AiUsageLevel];
  }
  return null;
}
