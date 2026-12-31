/**
 * Acknowledgment forms (privacy notices, certifications, arbitration, e-signatures) the user may opt in to having
 * confirmed for them. Pure. Only the user's saved toggles ever decide these; the model never does.
 */

import { MAPPING_LABEL_MAX } from "./label-cap";

export type AckCategory =
  | "PRIVACY_NOTICE"
  | "DATA_CONSENT"
  | "TERMS"
  | "AI_NOTICE"
  | "ACCURACY_CERTIFICATION"
  | "ARBITRATION"
  | "BACKGROUND_CHECK_CONSENT"
  | "MARKETING_OPT_IN"
  | "ESIGNATURE"
  | "DEMOGRAPHIC_CONSENT";
export type AckClass = AckCategory | "OTHER";

export const ACK_DESCRIPTIONS: Readonly<Record<AckCategory, string>> = {
  PRIVACY_NOTICE: "Privacy notice",
  DATA_CONSENT: "Data-processing consent",
  TERMS: "Terms and conditions",
  AI_NOTICE: "AI-in-hiring notice",
  ACCURACY_CERTIFICATION: "Accuracy certification",
  ARBITRATION: "Arbitration agreement",
  BACKGROUND_CHECK_CONSENT: "Background check consent",
  MARKETING_OPT_IN: "Marketing opt-in",
  ESIGNATURE: "Electronic signature",
  DEMOGRAPHIC_CONSENT: "Demographic survey data consent",
};

/** Labels at least this long may have been cut off by the page reader, hiding an arbitration clause. */
const TRUNCATED_AT = MAPPING_LABEL_MAX - 10;

const words = (text: string): string =>
  text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/** Something that asks the person to accept or confirm; a bare question about a topic has none. */
const CUE_RE =
  /\b(acknowledg\w*|agree|agrees|consent\w*|confirm\w*|certify|certification|attest\w*|hereby|i understand|i accept|accept the|i have read|please (read|review)|read and understood|affirm|declare|receipt)\b/;
/** Never confirmed for the user, whatever else the label says. */
const BLOCKED_RE =
  /\b(opt(ing)? out|do not (agree|consent|wish)|don t (agree|consent)|decline|non ?compet\w*|non ?solicit\w*|non ?disclosure|nda|restrictive covenant|indemnif\w*|credit (check|report)|convicted|conviction|felony|misdemeanor|criminal|salary|compensation|sponsor\w*|visa|authori[sz]ed to work|government official|relatives?|conflict of interest|will not use|not to use|without (using |the use of )?ai)\b/;
const MARKETING_RE =
  /\b(newsletters?|job alerts?|marketing|promotional|talent (community|network|pool)|keep (me|you) (informed|updated|posted)|subscribe)\b|\b(receiv\w*|send\w*|opt\w*|consent\w*|agree\w*)\b.*\b(sms|text messages?)\b|\b(sms|text messages?)\b.*\b(updates|alerts|opt)\b|\b(future|other) (job )?(opportunit\w*|openings?|roles?|positions?)\b.*\b(contact|email|notify|consider)\b|\b(contact|email|notify|consider)\w*\b.*\b(future|other) (job )?(opportunit\w*|openings?|roles?|positions?)\b/;
const BACKGROUND_RE = /\b(background (check|screen\w*|investigation|verification)s?|drug (test|screen)\w*|consumer report)\b/;
const ARBITRATION_RE = /\barbitrat\w*\b/;
const PRIVACY_RE = /\bpersonal (information|data) (protection )?(policy|notice|statement)\b|\bprivacy (notice|policy|statement)\b|\b(applicant|candidate) privacy\b|\b(important )?privacy information\b/;
/** "Allow us to process your personal information" and nothing more: no sharing, marketing or other roles. */
const LIMITED_PROCESSING_RE =
  /^(required )?(i )?(allow|permit) (us|\w+) to (process|use) (my|your) (personal )?(data|information)( (to|for) (process(ing)?|review(ing)?|evaluat\w+|consider\w*) (this|my|your) (job )?application)?( required)?$/;
const DATA_RE =
  /\b(processing|retention|collection|storage|use|process|retain|store|collect) (of )?(my|your) (personal )?(data|information)\b|\b(my|your) (personal )?(data|information) (to be |being |will be )?(processed|retained|stored|collected)\b|\bdata (processing|protection|retention|privacy consent)\b|\bgdpr\b/;
const ACCURACY_RE =
  /\bknowingly (withheld|omitted|falsified)\b|\btrue and (correct|accurate|complete)\b|\b(information|answers|statements|application)\b.*\b(is|are|be)\b.*\b(true|accurate|correct|complete|truthful)\b/;
const NOTETAKER_RE = /\bnote ?takers?\b|\btranscri\w*\b/;
const AI_RE =
  /\b(may|might|will|we) (also )?uses?\b.*\b(ai|artificial intelligence|automated)\b|\buse of (ai|artificial intelligence|automated)\b|\b(ai|artificial intelligence) (notice|policy|disclosure|guidelines|tools? to (assist|support)|note ?takers?)\b/;

/*
 * Consent to processing the answers of a demographic / self-identification survey. Matched as the WHOLE label, so a
 * demographic question, a refusal, or a sentence that also asks for anything else never fits.
 */
const COMPANY_WORD =
  "(?!(?:and|or|not|no|never|nor|sell\\w*|shar\\w*|disclos\\w*|transfer\\w*|market\\w*|third|part(?:y|ies)|partners?|vendors?|affiliates?|subsidiaries|collect\\w*|stor\\w*|process\\w*|us(?:e|es|ed|ing)|retain\\w*|my|the|to)\\b)[\\p{L}\\p{N}]+";
const COMPANY = `(?:(?:the )?(?:${COMPANY_WORD} ){1,4}?(?:and (?:its )?(?:affiliates|subsidiaries) )?)?`;
const CONSENT =
  "(?:(?:please )?(?:(?:by )?(?:checking|ticking|selecting|clicking)|check|tick|select) (?:this|the) (?:box|checkbox) (?:(?:to|if you) )?)?(?:(?:i|you) )?(?:(?:hereby|voluntarily|expressly|freely|also) )?(?:consent|agree|give (?:my )?consent|authori[sz]e|allow|permit|acknowledge and (?:consent|agree))(?: and (?:consent|agree|acknowledge))?(?: to)? ";
const VERB = "(?:collect(?:s|ing)?|collection|stor(?:e|es|ing|age)|process(?:es|ing)?|us(?:e|es|ing)|retain(?:s|ing)?|retention)";
const DONE = "(?:collected|stored|processed|used|retained)";
const TOPIC =
  "(?:diversity and demographics?|demographics?|(?:voluntary )?self identification|self id|diversity(?: equity)?(?: and)? inclusion|diversity|dei|eeoc?|equal (?:employment )?opportunity)";
const NOUN = "(?:responses?|answers?|information|data)";
const SUBMITTED = "(?: i (?:have )?(?:provided?|submit(?:ted)?|gave|give|given))?";
const SURVEY_ANSWERS = `(?:my|the) (?:(?:voluntary|personal) )?(?:${NOUN}${SUBMITTED}(?: in response)?(?: (?:to|in|on|for|within))? (?:(?:the|this|these|any|your|our) )?(?:voluntary )?${TOPIC}(?: (?:data|information))? (?:surveys?|questions?|questionnaires?|forms?|sections?)|(?:voluntary )?${TOPIC} (?:(?:survey|questionnaire) )?${NOUN})`;
const WHERE = `${SUBMITTED}(?: (?:above|below|on this (?:page|application|form)))?`;
const PURPOSE = `(?: by (?:${COMPANY_WORD} ){0,3}${COMPANY_WORD})?(?: (?:for|to support) (?:the purposes? of )?(?:(?:monitoring|measuring|improving|reporting on) )?(?:(?:our|its) )?(?:diversity(?: and inclusion)?|equal (?:employment )?opportunity|eeo)(?: (?:purposes|reporting|monitoring|efforts|initiatives))+)?(?: as (?:described|set out|outlined|explained) (?:above|below))?`;
const DEMOGRAPHIC_CONSENT_RE = new RegExp(
  `^(?:required )?${CONSENT}${COMPANY}(?:to )?(?:(?:the )?${VERB}(?: (?:and )?${VERB})* (?:of )?${SURVEY_ANSWERS}${WHERE}|${SURVEY_ANSWERS}${WHERE} being ${DONE}(?: (?:and )?${DONE})*)${PURPOSE}(?: required)?$`,
  "u",
);

/* "I agree with the terms and conditions", as the WHOLE label: anything bundled with it is another agreement. */
const TERMS_RE =
  /^(required )?(yes )?(i )?((have )?read (and )?)?(agree|agreed|accept|accepted|consent|acknowledge)( and (agree|accept))?( to| with)? (the |these |our )?(terms( and)? conditions|terms of (use|service)|terms|conditions of use)( and (the )?privacy (policy|notice|statement))?( required)?$/;

export const isTermsLabel = (label: string): boolean => TERMS_RE.test(words(label));

export function isDemographicConsentLabel(label: string): boolean {
  return DEMOGRAPHIC_CONSENT_RE.test(words(label));
}

export const SIGNATURE_LABEL_RE =
  /^(please )?(your |applicant |candidate )?((electronic|digital|e) )?signature( of (applicant|candidate))?$|\b(electronic|digital|e) ?signature\b|\btype (your )?(full )?(legal )?name\b.*\b(sign\w*)\b|\bsign\b.*\b(typing|type)\b.*\bname\b|^(please )?sign (here|your (full )?name)/;

const FORMAT_HINT_RE = /\b(mm|dd|yyyy|yy)\b/g;
const SIGNATURE_DATE_RE = /^(today s|current|signature|e signature) date$|^date (signed|of signature)$|^today s date\b|^date of (today|signing)$/;

const stripHints = (label: string): string => words(label).replace(FORMAT_HINT_RE, " ").replace(/\s+/g, " ").trim();

export function isSignatureLabel(label: string): boolean {
  const n = words(label);
  return SIGNATURE_LABEL_RE.test(n) && !/\bdate\b/.test(n);
}

/** "Today's date" / "Date signed"; a bare "Date" only when it sits next to a signature field. */
export function isSignatureDateLabel(label: string, besideSignature = false): boolean {
  const n = stripHints(label);
  return SIGNATURE_DATE_RE.test(n) || (besideSignature && n === "date");
}

/** Whether the field at `index` has a signature field right before or after it. */
export function isBesideSignature(labels: readonly string[], index: number): boolean {
  return [labels[index - 1], labels[index + 1]].some((l) => l !== undefined && isSignatureLabel(l));
}

const NEGATIVE_OPTION_RE = /\b(not|don t|decline\w*|disagree|no|never|opt out|withhold|refuse)\b/;
const AFFIRMATIVE_OPTION_RE =
  /^(yes|i (hereby |do )?(acknowledge|agree|consent|confirm|certify|accept|understand|have read)|acknowledged?|agreed?|accept(ed)?|confirm(ed)?|consent(ed)?|read and (understood|acknowledged))\b/;

/** The single option that accepts, by its opening words. Never one that declines or adds marketing. */
export function chooseAffirmativeOption(options: readonly string[]): number | null {
  const hits = options.flatMap((option, i) => {
    const o = words(option);
    return AFFIRMATIVE_OPTION_RE.test(o) && !NEGATIVE_OPTION_RE.test(o) && !MARKETING_RE.test(o) ? [i] : [];
  });
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

/* Every word a plain "what I told you is true" statement is made of. Any other word is another term, and the user's. */
const CERTIFICATION_WORDS = new Set(
  ("i hereby certify attest affirm confirm declare acknowledge understand agree that all of the information answers responses statements provided given furnished submitted contained in on this my application resume cv and or any supporting documents document materials is are was were true complete correct accurate truthful to best knowledge belief " +
    "misrepresentation misrepresentations omission omissions falsification falsifications false misleading incomplete statement fact facts material may will can could shall disqualify disqualification me from further consideration for employment position hiring process result termination dismissal discharge if discovered at time later date hired employed rejection refusal offer withdrawal grounds be considered immediate an employee job a am have has been herein made such it they also").split(" "),
);
const FALSEHOOD_RE = /\b(misrepresent\w*|falsif\w*|omissions?|false|misleading|incomplete)\b/;

/** A description that says only that the application is truthful, and what a falsehood costs. Read whole. */
export function isPureCertification(text: string): boolean {
  const n = words(text);
  if (!ACCURACY_RE.test(n) || n.split(" ").some((w) => !CERTIFICATION_WORDS.has(w))) return false;
  // "Terminated at any time" on its own is at-will employment.
  if (/(?<!\b(?:discovered|hired|employed) )\bat any time\b/.test(n)) return false;
  const sentences = text.split(/[.;!?]+/).map(words).filter(Boolean);
  return sentences.every((s) => ACCURACY_RE.test(s) || FALSEHOOD_RE.test(s));
}

/** A box labelled only "I Acknowledge" (or agree, certify ...), whose description is what is acknowledged. */
export const isBareAcknowledgment = (label: string): boolean => GENERIC_LABEL_RE.test(words(label));

export interface AckQuestion {
  label: string;
  /** Text around the field; only read when the label itself is just "I agree" and the like. */
  nearbyText?: string | undefined;
  /** Absent = not known (a lone checkbox, or a menu that has not been opened). */
  options?: readonly string[] | undefined;
}

const GENERIC_LABEL_RE = /^(i )?(acknowledge|agree|consent|confirm|accept|certify|yes)(d|ment)?$/;

/** Every kind of agreement the question asks for; empty when it is not an acknowledgment. */
export function ackCategories(q: AckQuestion): AckCategory[] {
  if (isDemographicConsentLabel(q.label)) return ["DEMOGRAPHIC_CONSENT"];
  const own = words(q.label);
  if (isSignatureLabel(q.label) && !MARKETING_RE.test(own) && !BACKGROUND_RE.test(own) && !BLOCKED_RE.test(own)) {
    return ARBITRATION_RE.test(own) ? ["ARBITRATION", "ESIGNATURE"] : ["ESIGNATURE"];
  }
  if (LIMITED_PROCESSING_RE.test(own)) return ["DATA_CONSENT"];
  if (TERMS_RE.test(own)) return PRIVACY_RE.test(own) ? ["TERMS", "PRIVACY_NOTICE"] : ["TERMS"];
  const n = GENERIC_LABEL_RE.test(own) && q.nearbyText ? `${own} ${words(q.nearbyText)}` : own;
  if (MARKETING_RE.test(n)) return ["MARKETING_OPT_IN"];
  if (BACKGROUND_RE.test(n)) return ["BACKGROUND_CHECK_CONSENT"];
  if (BLOCKED_RE.test(n)) return [];

  // A notetaker question is a consent only when there is a way to consent to it.
  const notetaker = NOTETAKER_RE.test(n) && /\b(ai|artificial intelligence)\b/.test(n);
  const consentOffered = q.options === undefined || chooseAffirmativeOption(q.options) !== null;
  if (notetaker) return consentOffered ? ["AI_NOTICE"] : [];
  const cued = CUE_RE.test(n) || (q.options ?? []).some((o) => CUE_RE.test(words(o)));
  if (!cued) return [];

  const found: AckCategory[] = [];
  if (PRIVACY_RE.test(n)) found.push("PRIVACY_NOTICE");
  if (DATA_RE.test(n)) found.push("DATA_CONSENT");
  if (AI_RE.test(n)) found.push("AI_NOTICE");
  if (ACCURACY_RE.test(n)) found.push("ACCURACY_CERTIFICATION");
  if (ARBITRATION_RE.test(n)) found.push("ARBITRATION");
  if (/\be ?signature\b|\belectronic signature\b/.test(n)) found.push("ESIGNATURE");
  return found;
}

export function classifyAcknowledgment(q: AckQuestion): AckClass {
  const found = ackCategories(q);
  // The most consequential one names a combined question.
  return found.find((c) => c === "ARBITRATION") ?? found[0] ?? "OTHER";
}

export interface AckSettings {
  autoAcknowledge?: boolean | undefined;
  /** The "true and complete" certification on its own; unset = autoAcknowledge covers it, as it always did. */
  autoCertify?: boolean | undefined;
  autoAcceptArbitration?: boolean | undefined;
  autoESign?: boolean | undefined;
  /** Its own /setup permission only: no other setting implies it. */
  autoDemographicConsent?: boolean | undefined;
  eSignatureName?: string | undefined;
}

/** True only when every agreement in the question is switched on. Marketing and background checks never are. */
export function ackAllowed(label: string, categories: readonly AckCategory[], s: AckSettings): boolean {
  const on = (c: AckCategory): boolean => {
    switch (c) {
      case "ARBITRATION":
        return s.autoAcceptArbitration === true;
      case "ESIGNATURE":
        return s.autoESign === true && Boolean(s.eSignatureName);
      case "DEMOGRAPHIC_CONSENT":
        return s.autoDemographicConsent === true;
      case "BACKGROUND_CHECK_CONSENT":
      case "MARKETING_OPT_IN":
        return false;
      case "ACCURACY_CERTIFICATION":
        return (s.autoCertify ?? s.autoAcknowledge) === true;
      default:
        return s.autoAcknowledge === true;
    }
  };
  if (label.length >= TRUNCATED_AT && s.autoAcceptArbitration !== true) return false;
  return categories.length > 0 && categories.every(on);
}

/** Today in the user's time zone (America/New_York when none is given), in the format the hint shows ("DD/MM/YYYY", "yyyy-mm-dd"), else MM/DD/YYYY. */
export function formatSignatureDate(hint: string | undefined, now: Date, timeZone = "America/New_York"): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((p) => p.type === type)?.value ?? "";
  const shape = /\b(yyyy|yy|mm|dd)([/\-.])(mm|dd)([/\-.])(yyyy|yy|dd|mm)\b/i.exec(hint ?? "");
  const tokens = shape ? [shape[1], shape[3], shape[5]] : ["mm", "dd", "yyyy"];
  const values: Record<string, string> = { yyyy: get("year"), yy: get("year").slice(-2), mm: get("month"), dd: get("day") };
  return tokens.map((t) => values[(t ?? "").toLowerCase()] ?? "").join(shape?.[2] ?? "/");
}
