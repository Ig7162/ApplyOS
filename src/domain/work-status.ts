/**
 * "What is your current work authorization status?" with a list naming citizens. A saved U.S. citizen takes the one
 * option that says citizen (alone, or "citizen or permanent resident"); everyone else answers it themselves. Never a
 * model's. Pure; takes normalized text.
 */
const STATUS_RE = /\b(work|employment) (authori[sz]ation|eligibility) status\b|\bcitizenship status\b|\bstatus of (your )?citizenship\b|\bstatus of (your )?(work|employment) (authori[sz]ation|eligibility)\b|\bdescribes your (current )?(work )?(eligibility|authori[sz]ation) to work\b/;
const NAMES_CITIZEN_RE = /\b(citizens?|citizenship|green card|permanent residen\w*)\b/;

const US = "(?:(?:of )?(?:the )?(?:united states|u s a|u s|us|usa))";
const RESIDENT = `(?:(?:a )?(?:${US} )?(?:lawful )?permanent resident(?: ${US})?(?: green card(?: holder)?)?|(?:a )?green card holder)`;
const CITIZEN_OPTION_RE = new RegExp(
  `^(?:(?:[a-h]|\\d{1,2}) )?(?:yes )?(?:i am )?(?:an? )?(?:${US} )?(?:citizen(?: or (?:an? )?(?:${US} )?national)?)(?: ${US})?(?: (?:by birth(?: or naturali[sz]ation)?|by naturali[sz]ation|including naturali[sz]ed(?: citizens?)?))?(?: (?:(?:and )?or )?${RESIDENT})?(?: i am (?:an? )?${US} citizen(?: and (?:i )?(?:am )?(?:legally )?authori[sz]ed to work in ${US})?)?$`,
);

const ANY_EMPLOYER_RE = /^(?:yes )?(?:i )?(?:can|am (?:legally )?(?:authori[sz]ed|able) to|(?:legally )?authori[sz]ed to) work (?:in the (?:united states|u s|us|usa) )?for any (?:united states |u s |us )?employer$/;

/** The one "Can work for any employer" option: for someone authorized who needs no sponsorship. Else null. */
export function anyEmployerOption(options: readonly string[]): number | null {
  const hits = options.flatMap((o, i) => (ANY_EMPLOYER_RE.test(o) ? [i] : []));
  return hits.length === 1 ? hits[0]! : null;
}

const EXPORT_STATUS_RE = /\b(export control\w*|export controlled|itar|ear|protected individuals?|u s persons?|us persons?)\b/;
const PICK_ONE_RE = /\b(are|is|do) (you|any|one)\b.*\b(any|which|one) of the following\b|\bwhich of the following\b.*\b(you|your)\b/;

/** "This job is export controlled. Are you any of the following?": a list of statuses, not a yes or no. */
export const isExportStatusLabel = (label: string): boolean => EXPORT_STATUS_RE.test(label) && PICK_ONE_RE.test(label) && !/\b(not|none|other than|except)\b/.test(label);

export const isWorkStatusQuestion = (label: string, options: readonly string[]): boolean => STATUS_RE.test(label) && options.some((o) => NAMES_CITIZEN_RE.test(o));

export const isWorkStatusLabel = (label: string): boolean => STATUS_RE.test(label);

/** The index of the one option a U.S. citizen takes, else null. */
export function citizenOption(options: readonly string[]): number | null {
  const hits = options.flatMap((o, i) => (CITIZEN_OPTION_RE.test(o) ? [i] : []));
  return hits.length === 1 ? hits[0]! : null;
}

const IS_US_PERSON_RE = /^(?:yes )?i am (?:currently )?(?:an? )?u ?s person$/;
const NOT_US_PERSON_RE = /^(?:no )?i am not (?:currently )?(?:an? )?u ?s person$/;

/** "I am currently a U.S. Person" / "I am not a U.S. Person", and nothing else on the list: the first. Else null. */
export function usPersonOption(options: readonly string[]): number | null {
  const at = options.findIndex((o) => IS_US_PERSON_RE.test(o));
  return options.length === 2 && at >= 0 && options.some((o) => NOT_US_PERSON_RE.test(o)) ? at : null;
}
