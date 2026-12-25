/**
 * Whose detail does a field ask for? Pure. A name, email, phone, address or job asked about ANOTHER person (referrer,
 * manager, reference, emergency contact, relative) or an organisation's contact details must never receive the
 * candidate's own. Such a field stays blank when optional and goes to the user when required.
 */

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();

/** "(please do not use your school email)" says what NOT to give: it names nobody. */
const NEGATED_ADVICE_RE = /\((?:\s*please)?\s*(?:do not|don['’]?t|not)\b[^)]*\)/gi;

const DATUM = "(?:(?:full|first|last) )?(?:name|names|e ?mail|phone|telephone|title|job title|address|contact|number|company|employer)";
const BOSS = "(?:manager|supervisor|recruiter)s?";
const BOSS_ADJ = "(?:your|current|previous|former|direct|immediate|hiring|last|most recent)";
const ARTICLES = "(?:(?:your|the|a|an|current|previous|former|direct|immediate|hiring|last|most recent) )*";

const PERSON_RES: readonly RegExp[] = [
  // "referred to as" is how someone likes to be called, not a referral.
  /\b(referr(er|ing)|referred(?! to\b)|referral|referee|references?)\b/,
  /\b(emergency|spouse|relatives?|family members?|next of kin|parents?|guardians?|mother|father|sibling|contact person)\b/,
  /\b(their|his|her|hers)\b/,
  /\b(friend|partner) s (full |first |last )?(name|e ?mail|phone|title|address)\b/,
  new RegExp(`\\b${BOSS}( s)? ${DATUM}\\b`),
  new RegExp(`\\b${DATUM}( number| address)? (of|for) ${ARTICLES}${BOSS}\\b`),
  new RegExp(`\\b${BOSS_ADJ} ${BOSS}\\b|^${BOSS}\\b`),
  /\bemployee( s)? (who|that|(full |first |last )?(name|e ?mail|phone|title))\b|\b(name|e ?mail|phone) (of|for) (the |a |an |your )?(current )?([\p{L}]+ )?employee\b/u,
];

const ORG = "(?:company|employer|organi[sz]ation|school|university|college|institution|business|agency)";
const CONTACT = "(?:phone|telephone|fax|e ?mail|address|street|city|state|province|zip( code)?|postal( code)?|country|county|location|website|contact|number)";
const ORG_RES: readonly RegExp[] = [
  new RegExp(`\\b${ORG}( s)?( (main|current|mailing|street|contact|office))? ${CONTACT}\\b`),
  new RegExp(`\\b(phone|telephone|e ?mail|address|city|state|zip( code)?|postal code|country|location|website|contact)( number| address)? (of|for) (your |the |a |this )?((current|previous|former|most recent) )?${ORG}\\b`),
];

/** True when the wording is about somebody else, or about an organisation's contact details. */
export function isAboutAnotherParty(label: string): boolean {
  const n = norm(label.replace(NEGATED_ADVICE_RE, " "));
  return PERSON_RES.some((re) => re.test(n)) || ORG_RES.some((re) => re.test(n));
}

/** A page section listing past jobs or schools: its boxes describe that entry, not where the candidate lives. */
const ENTRY_SECTION_RE = /\b(work (history|experience)|employment( history| record)?|(previous|past|prior|current) (employers?|employment)|education( history)?|employer)(?=\b|\d)|^experience\b/;

export const isHistorySection = (section: string | undefined): boolean => section !== undefined && ENTRY_SECTION_RE.test(norm(section));
