/**
 * "Which of the following technologies do you have experience with? Select all that apply": the boxes the candidate's own
 * resume names. Pure. A box is ticked only when every word of it is a known technology or filler around one, so nothing
 * vague or larger than the resume ("Identity and access management", "Advanced AWS networking") is ever claimed. The
 * rest stay empty for the user, who is asked to look the list over.
 */
import { normalizeLabel } from "./form-field-mapping";
import { containsWord, isSupported, normalizeText, termsIn, type Term } from "./resume-terms";

const THINGS = "(?:technolog(?:y|ies)|tools?|(?:programming |coding |scripting )?languages?|frameworks?|librar(?:y|ies)|platforms?|databases?|technical (?:concepts?|skills?)|software|tech stacks?)";
const LISTED_RE = new RegExp(`\\b(?:which|what|select|check|choose|indicate|mark)\\b.{0,60}\\b${THINGS}\\b.{0,80}\\b(?:experience|worked with|used|use|familiar|know|comfortable)\\b|\\b(?:experience|worked|familiar|comfortable)\\b.{0,30}\\b(?:with|in|using)\\b.{0,40}\\b(?:following|these|below)\\b.{0,30}\\b${THINGS}\\b`);
/** How well, how long, how much of it, or something other than experience: only the user can say. */
const MORE_ASKED_RE = /\b(proficien\w*|fluen\w*|expert\w*|advanced|strong\w*|years?|months?|rate|level|professional(ly)?|production|prefer\w*|interested|want to|like to|learn|certif\w*|daily|most|primary|best|spoken|speak)\b/;

export const isSkillsChecklist = (label: string): boolean => {
  const n = normalizeLabel(label);
  return LISTED_RE.test(n) && !MORE_ASKED_RE.test(n);
};

/** Everyday names of a box, for what the vocabulary lists in another word order. `backing`: what in the resume shows it. */
const PHRASES: ReadonlyArray<{ option: RegExp; backing: RegExp }> = [
  { option: /\bautomated (?:software )?test(?:s|ing)\b|\bsoftware test automation\b/i, backing: /\bautomated tests?\b|\b(?:Playwright|Selenium|Cypress|Jest|Vitest|JUnit|pytest)\b/i },
  { option: /\b(?:building|developing|testing)(?:,? (?:and|or) (?:building|developing|testing))? AI[- ](?:enabled|powered) (?:applications?|tools?|features?)\b/i, backing: /\bLLM APIs?\b|\bAI[- ]powered\b/i },
];
const FILLER = /\b(?:and|or|other|others|comparable|similar|equivalent|related|such as|like|e g|etc|services?|tools?|platforms?|languages?|frameworks?|librar(?:y|ies)|databases?|providers?|technolog(?:y|ies)|programming|development|experience|with|using|the|a|an|http|https|json|pipelines?|apis?)\b/gi;

/** Does the resume show this whole box? "A or B" needs one of them, "A, B and C" every one. */
function shows(option: string, resume: string): boolean {
  const text = normalizeText(option);
  const phrase = PHRASES.find((p) => p.option.test(text));
  if (phrase) return text.replace(phrase.option, " ").replace(FILLER, " ").replace(/[^\p{L}\p{N}]+/gu, "") === "" && phrase.backing.test(resume);
  const terms = termsIn(text);
  if (terms.length === 0) return false;
  let rest = text;
  const names = (t: Term): string[] => [t.name, ...(t.aliases ?? [])];
  for (const name of terms.flatMap(names).sort((a, b) => b.length - a.length)) rest = rest.replace(new RegExp(`(?<![A-Za-z0-9+#])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9+#])`, "gi"), " ");
  if (rest.replace(/[^\p{L}\p{N}]+/gu, " ").replace(FILLER, " ").trim() !== "") return false;
  // "React Native" names React too, and only its longest name counts.
  const own = terms.filter((t) => !terms.some((o) => o !== t && o.name.length > t.name.length && containsWord(o.name, t.name)));
  const holds = (t: Term) => isSupported(t, resume);
  return /\bor\b|\//i.test(text) ? own.some(holds) : own.every(holds);
}

/** The boxes to tick, in the form's order; empty when the resume shows none of them. */
export function skillsToTick(options: readonly string[], resume: string): string[] {
  return options.filter((o) => shows(o, resume));
}
