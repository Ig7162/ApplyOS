/**
 * A long label that is a legal preamble followed by one ordinary question ("...See our Applicant Privacy Notice for
 * details. Will you now or in the future require ... sponsor you ...?"). Pure. The question is handed back only when
 * nothing before it could change what it means or what answering it accepts; the rules alone use it. Labels, learned
 * answers, reports and the model's block list keep the whole label.
 */
import { countriesNamed } from "./countries";

const ABBREVIATION_RE = /\b(e\.g|i\.e|u\.s\.a|u\.s|u\.k|etc|inc|llc|ltd|co|corp|no|vs|st|mr|ms|dr)\./gi;
const QUESTION_START_RE = /^(will|would|do|does|did|are|is|am|have|has|can|could|what|which|how|where|when)\b/i;
/** Turns the answer round, or makes the question depend on something said before it. */
const ALTERS_RE =
  /\b(if not|if no|if so|unless|otherwise|instead|opposite|reverse\w*|except|for (the )?purposes? of|the following|below|includes?|means|refers to|defined|regardless|even if|only if)\b/i;
/** An instruction about which answer to give. */
const INSTRUCTION_RE = /\b(answer|select|choose|respond|reply|mark|check|indicate|enter|say|pick|click|tick)\b/i;
const YES_NO_WORD_RE = /["'\u2018\u2019\u201c\u201d]\s*(yes|no)\s*["'\u2018\u2019\u201c\u201d]|\b(yes|no)\b/i;
/** The one mention of an answer that is allowed: a statement of what it leads to. */
const CONSEQUENCE_RE =
  /^(please note:? )?(that )?(selecting|answering|choosing) ["'\u2018\u201c]?(yes|no)["'\u2019\u201d]?\b[^.]{0,80}\bwill\b[^.]{0,120}\b(screened out|disqualif\w+|reject\w+|not (be )?(considered|eligible)|ineligible|removed)\b/i;
/** Something answering would accept, or a subject that is only ever the user's. */
const ACCEPTS_RE =
  /\b(agree\w*|acknowledg\w*|consent\w*|attest\w*|certif\w*|hereby|arbitrat\w*|waiv\w*|authori[sz]e[sd]? (us|the|our|\w+ to)|by (submitting|answering|selecting|checking|clicking|continuing|applying)|you (confirm|represent|warrant|declare|understand)|i (confirm|understand|declare))\b/i;
const PRIVATE_SUBJECT_RE =
  /\b(gender|race|racial|ethnic\w*|hispanic|latino|veteran|disabilit\w*|sexual orientation|transgender|demographic|self.?identif\w*|clearance|polygraph|criminal|convict\w*|background check|drug (test|screen)\w*)\b/i;

const unstar = (text: string): string => text.replace(/\(\s*(required|optional)\s*\)/gi, " ").replace(/[*\u2731]/g, " ").replace(/\s+/g, " ").trim();

function sentences(text: string): string[] {
  const held = text.replace(ABBREVIATION_RE, (m) => m.replace(/\./g, "\u0000"));
  return held
    .split(/(?<=[.!?]["'\u2019\u201d)]?)\s+/)
    .map((s) => s.replace(/\u0000/g, "."))
    .filter(Boolean);
}

/** An answer that gets the application screened out, and talk of answering it: both in one label. */
const SCREENED_RE = /\b(screen\w* (you )?out|screened out|disqualif\w+|automatically (be )?reject\w*|not (be )?(considered|eligible)|ineligible)\b/i;
const ANSWERING_RE = /\b(question|answer\w*|select\w*|choos\w*|respond\w*)\b/i;

/** Does answering this decide whether the application is screened out? Such a label is never answered on part of it. */
export const isScreenOut = (label: string): boolean => SCREENED_RE.test(label) && ANSWERING_RE.test(label);

/**
 * The one question sentence of a screen-out label, when nothing around it could change what it means. Null = the label
 * does not hold the question (or not plainly), so it is the user's.
 */
export function screenedQuestion(label: string): string | null {
  const text = unstar(label);
  if (text.split("?").length !== 2) return null;
  const all = sentences(text);
  const question = all.find((s) => s.endsWith("?"));
  if (!question || !QUESTION_START_RE.test(question)) return null;
  for (const s of all) {
    if (s === question) continue;
    if (ALTERS_RE.test(s) || ACCEPTS_RE.test(s) || PRIVATE_SUBJECT_RE.test(s)) return null;
    if (CONSEQUENCE_RE.test(s)) continue;
    if (INSTRUCTION_RE.test(s) || YES_NO_WORD_RE.test(s)) return null;
    if (countriesNamed(s).some((c) => c !== "United States")) return null;
  }
  return question;
}

/**
 * The final question of a label with a harmless preamble, else null. `aboutClearance`: a clearance may be the reason
 * given for asking (used for citizenship, which has its own saved answer).
 */
export function finalQuestion(label: string, aboutClearance = false): string | null {
  const text = unstar(label);
  if (!text.endsWith("?") || text.split("?").length !== 2) return null;
  const all = sentences(text);
  const question = all.at(-1);
  if (!question || all.length < 2 || !QUESTION_START_RE.test(question)) return null;
  for (const s of all.slice(0, -1)) {
    if (ALTERS_RE.test(s) || ACCEPTS_RE.test(s) || PRIVATE_SUBJECT_RE.test(aboutClearance ? s.replace(/\bclearances?\b/gi, " ") : s)) return null;
    if (CONSEQUENCE_RE.test(s)) continue;
    if (INSTRUCTION_RE.test(s) || YES_NO_WORD_RE.test(s)) return null;
    if (countriesNamed(s).some((c) => c !== "United States")) return null;
  }
  return question;
}

/** A note under a question about what the answer is for, or what comes after hiring. It asks and grants nothing. */
const HARMLESS_NOTE_RE =
  /^\(?(?:please )?note:? if (?:hired|an offer is made)[^.]{0,20} (?:a )?form i-9\b[^.]{0,160}\.?\)?$|^\(?this information will (?:not|only) be used\b[^.]{0,160}\.?\)?$/i;

/**
 * The one question a label OPENS with, when all that follows is a harmless statement ("Are you based in the U.S.? We are
 * only able to hire within the U.S. at this time."): the same guards as before a final question. Else null.
 */
export function leadingQuestion(label: string): string | null {
  const text = unstar(label);
  if (text.split("?").length !== 2 || text.endsWith("?")) return null;
  const [question, ...after] = sentences(text);
  if (!question?.endsWith("?") || after.length === 0 || !QUESTION_START_RE.test(question)) return null;
  for (const s of after) {
    if (HARMLESS_NOTE_RE.test(s.trim())) continue;
    if (ALTERS_RE.test(s) || /\bif\b/i.test(s) || ACCEPTS_RE.test(s) || PRIVATE_SUBJECT_RE.test(s) || INSTRUCTION_RE.test(s) || YES_NO_WORD_RE.test(s)) return null;
    if (countriesNamed(s).some((c) => c !== "United States")) return null;
  }
  return question;
}
