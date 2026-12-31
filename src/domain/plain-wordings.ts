/**
 * Everyday wordings of questions the rules already answer ("Work Authorization", "US Citizen?", "What did you study?"),
 * said again in the words the rules know. Pure. It names a question and never an answer: the rule's own guards, and
 * whether anything is saved, still decide.
 *
 * Every pattern is the WHOLE wording. A negated, reversed, bundled or conditional question, or one about somebody else,
 * matches nothing and is handled as before. Never add a pattern that ignores words it does not know.
 */

/** Lowercase, apostrophes dropped, "U.S." one word, punctuation gone; a slash or an ampersand stays a word of its own. */
export function wordingText(label: string): string {
  return label
    .toLowerCase()
    .replace(/\(\s*(required|optional)\s*\)/g, " ")
    .replace(/\(s\)/g, "s")
    .replace(/['\u2019\u2018`]/g, "")
    .replace(/\bu\.?\s?s\.?(?:\s?a\.?)?(?![a-z])/g, " us ")
    .replace(/\bunited states(?: of america)?\b/g, "us")
    .replace(/&/g, " and ")
    .replace(/\//g, " / ")
    .replace(/[^\p{L}\p{N}/\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const ASK = "(?:please )?(?:(?:select|indicate|choose|provide|enter|specify|state|list|share|confirm) )?";
const WHATS = `(?:${ASK}(?:what is |whats |which is )?(?:your |the )?)`;
const NOW = "(?:(?:current|currently|present) )?";
const LATEST = "(?:(?:current|primary|main|most recent|latest|academic|college|undergraduate|undergrad|university|degree|bachelors) )*";
const OR = "(?: (?:or|and|/) | / )";
const FIELD = "(?:majors?|field of study|fields of study|area of study|areas of study|course of study|program of study|discipline|academic discipline|concentration|area of concentration|specialization|specialisation)";

const IN_US = "(?:(?:lawfully |legally )?(?:in|within|for) (?:the )?us)";
const LAWFUL = "(?:legally |lawfully )?";
const VALID = "(?:(?:valid|current|unrestricted|legal|full|permanent) )*";
const AUTH = "(?:work )?authori[sz]ation";
const HIRED = "(?:(?:if|upon|after) (?:hired?|hiring|employment|an offer|offer)(?: is made)? )?";
const ELIGIBLE = "(?:identity and )?(?:(?:your|legal|employment) )*(?:authori[sz]ation|eligibility|right)(?: to work)?(?: legally)?";

const CLEARANCE = "(?:(?:us|dod|government|security|federal) )*clearance";
const LEVEL = "(?: levels?| types?)?";

const ANY_CLEARANCE = `(?:(?:us|dod|dow|government|security|federal|secret|top secret) )*clearance`;
const HEARD = "(?:hear|hear about|find|find out|learn|come across|discover|become aware)";
const THIS_JOB = "(?:us|(?:this|the|our|your)(?: (?:job|role|position|opportunity|opening|posting|vacancy|company|listing))+)";

/** The canonical label, then the wordings that mean it. First match wins. */
const WORDINGS: ReadonlyArray<readonly [canonical: string, wording: RegExp]> = [
  ["Major", new RegExp(`^${WHATS}${LATEST}${FIELD}(?:${OR}${LATEST}${FIELD})*$`)],
  ["Major", /^what (?:are you (?:currently )?studying|did you study|do you study|is your degree in|was your (?:college |undergraduate )?major)(?: (?:in|at) (?:college|university|school))?$/],
  ["School", /^which (?:university|college|school) (?:are you currently attending|do you (?:currently )?attend|did you (?:last )?attend)(?: or did you last attend)?$/],
  ["School", /^(?:(?:your |undergraduate |college )*alma mater|where (?:are you (?:currently )?studying|do you (?:currently )?(?:study|go to (?:school|college))|did you (?:study|go to (?:school|college))))$/],
  ["Phone", /^(?:(?:please )?(?:provide|enter) )?(?:your |the )?(?:best |primary |main |preferred |daytime )*contact (?:number|no)(?: to (?:reach|call) you)?$/],

  // One part of the date only when only that part is asked for.
  ["Graduation date (Year)", /^(?:(?:please )?(?:select|provide|enter|indicate) )?(?:what is )?(?:your )?(?:(?:expected|anticipated|estimated|college|university|undergraduate) )*(?:graduation year|year of graduation|grad year)$/],
  ["Graduation date (Year)", /^(?:in )?(?:what|which) year (?:do|did|will|are) you (?:expect to |plan to |expecting to )?(?:graduate|graduating)$/],
  ["Graduation date (Year)", /^(?:please )?(?:include|provide|select|enter|indicate) your (?:(?:intended|expected|anticipated) )?graduation year for (?:the|your) degree(?: or relevant learning program)?(?: that)? you are currently pursuing(?: or have completed)?$/],
  ["Graduation date (Month)", /^(?:(?:please )?(?:select|provide|enter|indicate) )?(?:what is )?(?:your )?(?:(?:expected|anticipated|estimated) )*(?:graduation month|month of graduation)$/],
  [
    "Graduation date",
    /^(?:(?:please )?(?:select|provide|enter|indicate|confirm) )?(?:what is |when is )?(?:your )?(?:(?:expected|anticipated|estimated|college|university|undergraduate|bachelors|degree) )*(?:graduation|grad)(?: (?:date|semester|term|quarter|month (?:and|\/) year))?(?: or (?:your )?(?:expected|anticipated) graduation date)?(?: (?:month (?:and |\/ )?year|mm \/ (?:yyyy|yy)))?$/,
  ],
  ["Graduation date", /^(?:(?:please )?(?:provide|enter) )?(?:your )?(?:(?:expected|anticipated|estimated) )?date of graduation(?: (?:month (?:and |\/ )?year|mm \/ yyyy))?$/],
  ["Graduation date", /^(?:when (?:are you (?:expecting to graduate|graduating)|(?:did|do) you or will you graduate|did or will you graduate)|(?:in )?(?:what|which) (?:month and year|semester|term) (?:do|did|will) you (?:expect to |plan to )?graduate)$/],

  ["How did you hear about this job?", new RegExp(`^(?:please )?(?:how|where) (?:did|do) you (?:first )?${HEARD}(?: about| of| out about)? ${THIS_JOB}$`)],
  ["How did you hear about this job?", /^how (?:were|are) you (?:first )?(?:made )?aware of (?:this|the|our) (?:job|role|position|opportunity|opening)$/],
  ["How did you hear about this job?", /^where did you (?:first )?see (?:this|the|our) (?:job|role|position|opportunity|opening|posting|job posting)(?: (?:advertised|posted|listed))?$/],
  ["How did you hear about this job?", /^how ?d you hear about (?:us|this (?:job|role|position))$/],
  ["How did you hear about this job?", /^(?:(?:application|applicant|candidate|job|referral|recruiting|recruitment) source|source of (?:application|referral)|hear about us|source)$/],

  ["Are you a U.S. citizen?", /^(?:us (?:citizen|citizenship)|(?:are you|is the applicant|can you confirm (?:that )?you are|please confirm (?:that )?you are|do you confirm (?:that )?you are) (?:currently |legally )?(?:a |an )?(?:us citizen|citizen of the us))$/],
  // The requirement and the question about it in one line, nothing else.
  ["Are you a U.S. citizen?", /^(?:(?:this|the) (?:role|position|job) requires|(?:this|the) (?:role|position|job) is (?:only )?open to|must be(?: a)?|applicants must be(?: a)?) us (?:citizenship|citizens?|citizens only)(?: only)? (?:are you (?:a |an )?us citizen|do you meet this requirement|do you (?:hold|have) us citizenship)$/],
  ["Are you a U.S. citizen?", /^one of the requirements for (?:this|these) (?:positions?|roles?|jobs?) is (?:that you are a us citizen|us citizenship) do you meet this requirement$/],
  ["Are you a U.S. citizen?", /^do you meet the us citizenship requirement(?: for this (?:role|position|job))?$/],
  ["Which country are you a citizen of?", /^what is your (?:country of )?(?:citizenship|nationality)$/],
  ["What is your current citizenship status?", new RegExp(`^${WHATS}${NOW}citizenship status$`)],

  ["What is your current work authorization status?", new RegExp(`^${WHATS}citizenship / (?:employment|work) (?:eligibility|authori[sz]ation)$`)],
  ["What is your current work authorization status?", new RegExp(`^${WHATS}${NOW}(?:us )?(?:(?:work|employment) authori[sz]ation|(?:work|employment) eligibility)(?: status)?(?: ${IN_US})?$`)],
  ["Are you legally authorized to work in the United States?", new RegExp(`^do you (?:currently )?(?:have|hold|possess) (?:the |a )?${VALID}${AUTH}(?: to (?:legally |lawfully )?work)? ${IN_US}$`)],
  ["Are you legally authorized to work in the United States?", new RegExp(`^(?:can|may) you ${LAWFUL}work ${IN_US}$`)],
  ["Are you legally authorized to work in the United States?", new RegExp(`^are you (?:currently )?${LAWFUL}(?:able|permitted|allowed|cleared) to ${LAWFUL}work ${IN_US}$`)],
  ["Are you authorized to work in the United States without sponsorship?", new RegExp(`^(?:can|may) you ${LAWFUL}work ${IN_US} without (?:the need for )?(?:any )?(?:visa |employer |company )?sponsorship(?: now or in the future)?$`)],
  ["Are you legally authorized to work in the United States?", new RegExp(`^${HIRED}(?:can|will|would) you (?:be able to )?(?:provide|submit|show|present|furnish) (?:documentation|documents|proof|evidence|verification)(?: (?:proving|of|to verify|verifying|showing))? ${ELIGIBLE}(?: to work)? ${IN_US}$`)],

  ["What is your current security clearance level?", new RegExp(`^${WHATS}(?:(?:current|active|level of) )*${CLEARANCE}${LEVEL}$`)],
  ["What is your current security clearance level?", new RegExp(`^${WHATS}(?:current )?highest level of ${CLEARANCE} (?:that )?you (?:currently|presently|now) (?:hold|have|possess)$`)],
  ["What is your current security clearance level?", new RegExp(`^what (?:level|type|kind) of ${CLEARANCE} do you (?:currently |presently )?(?:hold|have|possess)$`)],
  ["Do you have an active security clearance?", new RegExp(`^(?:active|current) ${ANY_CLEARANCE}$`)],

  ["Will you now or in the future require visa sponsorship?", /^(?:(?:do you )?now or in the future will you|will you now or in the future|do you now or will you in the future) (?:need|require) (?:any )?immigration (?:assistance|support|sponsorship|help)$/],
  ["What is your earliest start date?", /^(?:if (?:offered|hired|selected)(?: (?:the|this) (?:position|role|job))? )?how (?:soon|quickly) (?:can|could|would|will) you (?:be able to |be available to )?(?:start|begin|join)$/],
];

/** "Do you currently possess a DoD Secret clearance or higher?": only ever answered "No", by someone saved as having none. */
const HELD_CLEARANCE_RE =
  /^do you (?:currently |presently )?(?:have|hold|possess) (?:an? )?(?:(?:active|current|us|dod|dow|dhs|doe|government|federal|security|secret|top secret|ts|sci|public trust|interim|ts \/ sci|\/) )*clearance(?: (?:or (?:higher|above)|level or (?:higher|above)))?$/;

const YES_NO_RE = /^(?:yes|no)\b/i;

/** Plain facts from the profile: how to use the list, said after the question, changes nothing about them. */
const FACTS: ReadonlySet<string> = new Set(["Major", "School", "Graduation date", "Graduation date (Year)", "Graduation date (Month)"]);

const named = (t: string): string | undefined => WORDINGS.find(([, re]) => re.test(t))?.[0];

/** "What is your major? Please choose the closest response ...": the one question comes first and asks for a fact. */
function factFirst(label: string): string | undefined {
  const parts = label.split("?");
  const [question, rest] = parts;
  if (parts.length !== 2 || !question || !rest || !/^\s*(?:please|if|select|choose|note)\b/i.test(rest)) return undefined;
  const fact = named(wordingText(question));
  return fact && FACTS.has(fact) ? fact : undefined;
}

/**
 * The words the rules know for this question, or null when it is not one of these wordings. `options` tell a bare
 * heading ("Work Authorization") asked as a yes or no from one asked as a list of statuses.
 */
export function plainWording(label: string, options?: readonly string[]): string | null {
  const t = wordingText(label);
  if (t === "" || t.length > 400) return null;
  if (HELD_CLEARANCE_RE.test(t) && /\b(?:active|current|currently|presently|or)\b/.test(t)) return "Do you have an active security clearance?";
  const canonical = named(t) ?? factFirst(label);
  if (!canonical) return null;
  const yesNo = options !== undefined && options.length > 0 && options.length <= 3 && options.every((o) => YES_NO_RE.test(o.trim()));
  if (yesNo && canonical === "What is your current work authorization status?") return "Are you legally authorized to work in the United States?";
  if (yesNo && canonical === "What is your current security clearance level?") return "Do you have an active security clearance?";
  // A yes or no is not a status, a school or a date: that is some other question under the same heading.
  if (yesNo && !/^(?:are|do|will) you\b/i.test(canonical)) return null;
  return canonical;
}
