/**
 * "What is your current work authorization status?" with a list naming citizens. A saved U.S. citizen takes the one
 * option that says citizen (alone, or "citizen or permanent resident"); everyone else answers it themselves. Never a
 * model's. Pure; takes normalized text.
 */
const STATUS_RE = /\b(work|employment) (authori[sz]ation|eligibility) status\b|\bcitizenship status\b|\bstatus of (your )?citizenship\b|\bstatus of (your )?(work|employment) (authori[sz]ation|eligibility)\b/;
const NAMES_CITIZEN_RE = /\b(citizens?|citizenship|green card|permanent residen\w*)\b/;

const US = "(?:(?:of )?(?:the )?(?:united states|u s a|u s|us|usa))";
const RESIDENT = `(?:(?:a )?(?:${US} )?(?:lawful )?permanent resident(?: ${US})?(?: green card(?: holder)?)?|(?:a )?green card holder)`;
const CITIZEN_OPTION_RE = new RegExp(
  `^(?:(?:[a-h]|\\d{1,2}) )?(?:yes )?(?:i am )?(?:an? )?(?:${US} )?(?:citizen(?: or (?:an? )?(?:${US} )?national)?)(?: ${US})?(?: (?:by birth(?: or naturali[sz]ation)?|by naturali[sz]ation|including naturali[sz]ed(?: citizens?)?))?(?: (?:and )?or ${RESIDENT})?$`,
);

export const isWorkStatusQuestion = (label: string, options: readonly string[]): boolean => STATUS_RE.test(label) && options.some((o) => NAMES_CITIZEN_RE.test(o));

export const isWorkStatusLabel = (label: string): boolean => STATUS_RE.test(label);

/** The index of the one option a U.S. citizen takes, else null. */
export function citizenOption(options: readonly string[]): number | null {
  const hits = options.flatMap((o, i) => (CITIZEN_OPTION_RE.test(o) ? [i] : []));
  return hits.length === 1 ? hits[0]! : null;
}
