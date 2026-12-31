/**
 * The questions /setup adds rules for. Pure. Every pattern is anchored to the WHOLE wording, so a negated, reversed,
 * bundled or conditional question matches nothing and is left to the user. Answers come only from what the user saved:
 * no saved fact = no answer (the ordinary rules then apply).
 */
import type { SetupFacts } from "@/db/types";
import type { CandidateAnswers } from "./candidate-answers";
import { yearsOption, yearsText } from "./experience-answers";
import { namedQuestion, type NamedQuestion } from "./named-questions";

type ScheduleFact = "overtime" | "weekends" | "holidays" | "nightShifts";

export type SetupQuestion =
  | { id: "preferredName" }
  | { id: "travelPercent"; percent: number | null; ask: "yesno" | "percent" }
  | { id: "nightShifts" | "weekends" | "holidays" | "overtime" | "onCall" }
  | { id: "eveningsAndWeekends" }
  | { id: "schedule"; needs: ScheduleFact[] }
  | { id: "relativeAtFinancialFirm"; every: boolean }
  | { id: "driversLicense" | "reliableTransport" | "reliableInternet" | "needsRelocationAssistance" }
  | { id: "openToContract" | "openToPartTime" | "openToInternship" }
  | { id: "currentlyEmployed" | "contactCurrentEmployer" | "currentlyEnrolled" | "relativesAtEmployers" }
  | { id: "workedForGovernment" | "debarred" | "otherPaidWork" | "livedInUsThreeOfFive" }
  | { id: "completedDegree"; level: "associate" | "bachelor" | "master" | "doctorate" }
  | { id: "certifications"; name: string | null }
  | { id: "technologies"; name: string; ask: "years" | "experience" | "professional" | "atLeast"; min?: number }
  | { id: "noticePeriod" }
  | { id: "workArrangement" }
  | { id: "clearance"; ask: "held" | "level" | "current" }
  /** `narrow`: one kind of project, or led in one way, which having led some project does not show. */
  | { id: "ledProject"; narrow: boolean }
  | NamedQuestion;

/** Lowercase, apostrophes dropped, trailing marks removed. "+", "#" and "." stay: "C++", "C#" and ".NET" are not "C". */
export function setupText(label: string): string {
  return label
    .toLowerCase()
    .replace(/\(\s*(required|optional)\s*\)/g, " ")
    .replace(/['\u2019\u2018`]/g, "")
    .replace(/\b(relative|family member|member)\(s\)/g, "$1s")
    .replace(/\bclearance\(s\)/g, "clearance")
    .replace(/[*\u2731]/g, " ")
    .replace(/\bu\.s\.a?\.?/g, "us")
    .replace(/[,;:()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s?.!]+$/, "");
}

const NEGATED_RE = /\b(not|no longer|unable|without|never|except|unless|other than|dont|wont|cant|cannot|arent|isnt)\b/;

const YOU = "(?:(?:are|would) you |are you currently )?";
const WILLING = "(?:able|willing|available|open|comfortable)(?: and (?:able|willing|available))?";
const AS_NEEDED = "(?: (?:as|when|if) (?:needed|required|necessary))?";
const work = (what: string) => new RegExp(`^${YOU}(?:${WILLING}) (?:to )?work(?:ing)? (?:on )?${what}${AS_NEEDED}$`);

const US_GOVERNMENT = "(?:the )?(?:us|united states)(?: federal)? government(?: as a civilian(?: employee)?)?";

const SIMPLE: ReadonlyArray<readonly [Exclude<SetupQuestion["id"], "technologies" | "certifications" | "completedDegree" | "travelPercent" | "clearance" | "schedule" | "relativeAtFinancialFirm" | "ledProject" | NamedQuestion["id"]>, RegExp]> = [
  ["workedForGovernment", new RegExp(`^have you (?:ever )?(?:been employed|worked) (?:by|for) ${US_GOVERNMENT}(?: before| previously)?$`)],
  ["debarred", /^(?:are you (?:now|currently) or have you ever been|are you currently|have you (?:ever )?been) (?:debarred|suspended or debarred|debarred or suspended) from (?:participat(?:ion|ing) in )?(?:us )?(?:federal |government )contract(?:s|ing)(?: or subcontract(?:s|ing))?$/],
  // These numbers only: "5 of the past 7" is another question.
  ["livedInUsThreeOfFive", /^have you (?:lived|resided) in (?:the )?(?:united states(?: of america)?|us|usa) for (?:at least )?(?:3|three) (?:out )?of the (?:past|last) (?:5|five) years(?: excluding (?:any )?(?:vacations?|holidays?|travel)(?: (?:and|or) (?:vacations?|travel|short trips?))? (?:outside|out of) [a-z .]{1,60})?$/],
  ["otherPaidWork", /^(?:if you accept (?:a|the|this) (?:position|offer|role|job)(?: (?:with|at) [\w&. -]{1,40}?)? )?(?:will|do you (?:plan|intend) to|are you going to) you (?:also )?(?:perform|continue|keep|do|maintain)?(?: (?:any )?(?:other |outside )?(?:paid )?work(?:ing)?)(?: paid or unpaid)? for any other (?:company|employer|organization|entity)(?: or (?:company|entity|organization))?$/],
  ["otherPaidWork", /^(?:will you|do you (?:plan|intend) to) (?:continue|keep|maintain) (?:any )?(?:other|outside) (?:paid )?(?:work|employment|jobs?)(?: after (?:starting|you start|joining))?$/],
  ["preferredName", /^(?:what is your )?preferred (?:first )?name$|^nickname$|^what (?:should we|would you like us to) call you$/],
  ["eveningsAndWeekends", work("(?:evenings|nights) (?:and|&) weekends")],
  ["weekends", work("weekends?(?: shifts?)?")],
  ["nightShifts", work("(?:a )?(?:nights?|evenings?|night ?shifts?|overnight(?: shifts?)?)")],
  ["overtime", work("overtime")],
  ["holidays", work("(?:public )?holidays?(?: shifts?)?")],
  ["overtime", new RegExp(`^${YOU}(?:${WILLING}) to (?:working )?overtime${AS_NEEDED}$`)],
  ["onCall", new RegExp(`^${YOU}(?:${WILLING}) to (?:participate in|be part of|join|take part in) (?:an |the |a )?on[- ]?call (?:rotation|schedule)${AS_NEEDED}$`)],
  ["onCall", work("(?:an )?on[- ]?call(?: (?:rotation|schedule|shifts?))?")],
  ["driversLicense", /^do you (?:currently )?(?:have|hold|possess) (?:a )?(?:current )?(?:valid )?(?:us )?driv(?:ers|ing) licen[cs]e$/],
  ["reliableTransport", /^do you (?:have|have access to) (?:your own )?reliable (?:transportation|transport)(?: (?:to and from|to) (?:work|the office))?$/],
  ["reliableInternet", /^do you have (?:access to )?(?:a )?reliable (?:high[- ]speed )?internet(?: (?:connection|access))?(?: at home)?$/],
  ["needsRelocationAssistance", /^(?:will|do|would) you (?:require|need) (?:any )?relocation (?:assistance|support|package)$/],
  ["openToContract", /^(?:are you (?:open|willing|interested) (?:to|in)(?: a| accepting a| considering a)?|would you (?:consider|accept)(?: a)?) contract(?:[- ]to[- ]hire)? (?:position|role|work|opportunity|opportunities|positions|roles)$/],
  ["openToPartTime", /^(?:are you (?:open|willing|interested) (?:to|in)(?: a| accepting a| considering a)?|would you (?:consider|accept)(?: a)?) part[- ]time (?:position|role|work|opportunity|opportunities|positions|roles)$/],
  ["openToInternship", /^(?:are you (?:open|willing|interested) (?:to|in)(?: an| accepting an| considering an)?|would you (?:consider|accept)(?: an)?) internships?(?: (?:position|role|opportunity|opportunities))?$/],
  ["currentlyEmployed", /^are you (?:currently|presently) employed$/],
  ["contactCurrentEmployer", /^(?:may|can) we contact your (?:current|present) employer$/],
  ["currentlyEnrolled", /^are you (?:currently|presently) (?:(?:a )?(?:full[- ]time )?student|enrolled(?: (?:in|at) (?:a |an )?(?:accredited )?(?:degree program|university|college|school|college or university|educational program))?)$/],
  ["noticePeriod", /^(?:what is )?(?:your )?(?:current )?notice period$|^how much notice (?:do you (?:need|have) to (?:give|provide)|would you need to give)(?: (?:to )?your (?:current )?employer)?$|^how long is your (?:current )?notice period$/],
  ["workArrangement", /^(?:what is )?(?:your )?preferred work(?:ing)? (?:arrangement|environment|model|location type|setting|style)$|^what (?:is your )?work(?:ing)? (?:arrangement|model) preference$|^do you prefer remote hybrid or (?:on[- ]?site|in[- ]office)(?: work)?$/],
];

const SCHEDULE_ITEM = "(?:occasional |some |periodic )?(?:overtime|weekends?|holidays?|evenings?|night ?shifts?|nights?)(?: hours| work| shifts?)?";
const SCHEDULE_LIST = `${SCHEDULE_ITEM}(?: (?:and/or |and or |and |or )?${SCHEDULE_ITEM})*`;
const SCHEDULE_RES: readonly RegExp[] = [
  new RegExp(`^${YOU}(?:${WILLING}) (?:to )?work(?:ing)? (?:on )?(${SCHEDULE_LIST})${AS_NEEDED}$`),
  new RegExp(
    `^(?:this|the) (?:position|role|job) (?:(?:may|might|will|can) )?(?:requires?|involves?|includes?) (${SCHEDULE_LIST})${AS_NEEDED}\\.? ` +
      `(?:are you|can you|will you)(?: (?:able|willing|available)(?: and (?:able|willing|available))? to)? (?:meet|fulfill|fulfil|accommodate|work) (?:this|these) (?:(?:scheduling|schedule) )?(?:requirements?|schedule|hours)$`,
  ),
];

/** Every part of the schedule the question names, so that "yes" means yes to all of it. */
function scheduleNeeds(list: string): ScheduleFact[] {
  const named: ReadonlyArray<readonly [ScheduleFact, RegExp]> = [["overtime", /overtime/], ["weekends", /weekend/], ["holidays", /holiday/], ["nightShifts", /night|evening/]];
  return named.flatMap(([fact, re]) => (re.test(list) ? [fact] : []));
}

const FINANCIAL_FIRM = "(?:(?:a|an) )?(?:proprietary trading firm|hedge fund|brokerage(?: firm)?|broker[- ]?dealer)";
const FINANCIAL_RELATIVE_RE = new RegExp(
  `^(?:is|are) (?:any )?(?:member|members) of your (?:household or (?:your )?immediate family|immediate family or household|household|immediate family) (?:currently )?(?:employed (?:by|at)|working (?:at|for)) (${FINANCIAL_FIRM}(?: (?:or |and )?${FINANCIAL_FIRM})*)$`,
);

const RELATIVES_RE =
  /^(?:do you (?:currently )?have|are any of your) (?:any )?(?:relatives?|family members?)(?: or (?:relatives?|family members?|(?:other )?individuals with whom you (?:have|share) a (?:close )?(?:personal )?relationship))?(?:(?: (?:who )?(?:are )?(?:currently )?)?(?:work(?:ing|s)?|employed) (?:at|for|by)| at(?! (?:home|the|this|your|an?|any) )) (.{1,60})$/;
const NOT_AN_EMPLOYER_RE = /\b(hedge funds?|brokerage|broker[- ]?dealers?|trading firms?|financial institutions?|or|and|government\w*|federal|public|agency|competitor\w*|customer\w*|vendor\w*|supplier\w*|official\w*)\b/;

const TRAVEL_YESNO_RE = new RegExp(`^${YOU}(?:${WILLING}) to travel(?: (?:for (?:work|this (?:role|position|job))))?(?: (?:up to |approximately |about |around )?(\\d{1,3}) ?(?:%|percent)(?: of (?:the )?time)?)?${AS_NEEDED}$`);
const TRAVEL_PERCENT_RE = /^(?:what (?:percentage|percent|%) of (?:the )?time are you (?:willing|able) to travel|how much (?:are you willing to travel|travel are you willing to do)|what (?:level|amount) of travel are you (?:willing|able|willing and able|able and willing) to do(?: for (?:work|this (?:role|position|job)))?|maximum travel(?: percentage| availability)?)$/;

const DEGREE_RE = /^(?:do you (?:currently )?(?:have|hold|possess)|have you (?:completed|earned|obtained|received)) (?:a |an )?(associates?|bachelors?|masters?|doctorate|phd|doctoral)(?: degree)?(?: or (?:higher|above))?(?: in any (?:field|discipline))?$/;

const EXPERIENCE_WORDS = "(?:(?:professional|hands[- ]on|work|commercial|industry) )*";
const USING = "(?:with|in|using|working with)";
const TECH_PATTERNS: ReadonlyArray<readonly ["years" | "experience" | "professional" | "atLeast", RegExp]> = [
  ["atLeast", new RegExp(`^do you (?:currently )?have (?:at least |a minimum of |minimum )?(\\d{1,2})\\+?(?: or more)? years?(?: of)? ${EXPERIENCE_WORDS}experience ${USING} (.+)$`)],
  ["years", new RegExp(`^how many years of ${EXPERIENCE_WORDS}experience (?:do you have )?${USING} (.+?)(?: do you have)?$`)],
  ["years", new RegExp(`^how many years of (.+?) ${EXPERIENCE_WORDS}experience do you have$`)],
  ["years", new RegExp(`^(?:total )?years of ${EXPERIENCE_WORDS}experience ${USING} (.+)$`)],
  ["years", new RegExp(`^(.+?) years of experience$`)],
  ["professional", new RegExp(`^do you have (?:any )?(?:professional|commercial) (?:work )?experience ${USING} (.+)$`)],
  ["experience", new RegExp(`^do you have (?:any )?(?:hands[- ]on )?experience ${USING} (.+)$`)],
];

const CERT_LIST_RE = /^(?:(?:which|what) (?:professional )?certifications do you (?:currently )?(?:hold|have)|(?:please )?list (?:any |your |all )?(?:relevant )?(?:professional )?certifications(?: (?:you (?:hold|have)))?|(?:professional )?certifications)$/;
const CERT_HELD_RE = /^do you (?:currently )?(?:have|hold|possess) (?:a |an |the )?(.+?)(?: certification| certificate)?$/;

const CLEARANCE_HELD_RE = /^do you (?:currently )?(?:have|hold|possess) (?:an? )?(?:active |current )?(?:us )?(?:government |dod |federal )?security clearance$/;
const CLEARANCE_LEVEL_RE = /^(?:active )?security clearance(?: -)? active$|^(?:what is )?(?:your )?current (?:and )?highest level of security clearance(?: (?:obtained|held))?$|^(?:what is )?(?:your )?(?:current )?(?:level of )?(?:active )?security clearance(?: level| type)?$|^what (?:level of )?(?:active )?security clearance do you (?:currently )?(?:hold|have)$/;

/*
 * "Do you hold an active ... clearance?", in any wording made of clearance words only. Only "no clearance" answers it: a
 * real one needs the level compared, which stays with the narrow wordings above. Obtaining, eligibility and citizenship
 * are not in the vocabulary, so those never match.
 */
const CLEARANCE_WORD = "(?:active|current|currently|an?|any|us|u s|united states|government|federal|dod|doe|department of defense|national|security|secret|top|ts|sci|ts/sci|ts sci|public|trust|with|and|or|higher|above|full|scope|ci|lifestyle|counterintelligence|poly|polygraph|level|interim|q|l)";
const CLEARANCE_CURRENT_RE = new RegExp(
  `^(?:do you (?:currently )?(?:have|hold|possess)|are you (?:currently )?(?:holding|in possession of)) (?:${CLEARANCE_WORD}[ /-]){0,12}clearance(?: (?:of any (?:level|kind|type)|at any level|level))?$`,
);
/** "(select all that apply)" says how to answer, not what is asked. */
const PICK_HINT_RE = / (?:please )?(?:select|check|choose) (?:all|any) (?:that|which) apply$/;
const IF_SO_RE = /[?.!]? if (?:yes|so)\b.*$/;

const PROJECT_KIND = "(?:(?:software|technical|engineering|development|coding|programming|team|group|cross-functional|professional|major|large|complex) )";
const LED_RES: readonly RegExp[] = [
  new RegExp(`^have you (?:ever |previously )?led (?:a |an |any |your own )?(${PROJECT_KIND}*)projects?( from start to finish| from beginning to end| end[- ]to[- ]end| professionally| at work)?(?: before| in the past)?$`),
  new RegExp(`^do you have (?:any )?(?:prior |previous |past )?experience (?:in |with )?leading (?:a |an |any )?(${PROJECT_KIND}*)projects?( from start to finish| from beginning to end| end[- ]to[- ]end)?$`),
];

const techKey = (name: string): string => setupText(name).replace(/\s+/g, " ");

/** Which question this is. `answers` is only read for the user's own typed technology and certification names. */
/** Words a list of who counts as a relative is made of. Anything else in it is a condition, and the user's. */
const KIN = new Set(
  ("spouse parent parents child children sibling siblings in-law in-laws grandparent grandparents grandchild grandchildren cousin cousins aunt uncle niece nephew domestic partner partners step half foster guardian " +
    "significant other others fiance fiancee roommate roommates anyone someone person persons member members of your the a household family relative relatives living residing who lives resides in with you or and any as well such etc relationship by blood marriage adoption dependent dependents dating romantic").split(" "),
);
const DEFINITION_RE = /^this (?:includes|may include|would include)(?: but (?:is |are )?not limited to)? (.+)$/;

/** The question without a trailing sentence that only says who counts as a relative. */
function withoutDefinition(t: string): string {
  const at = t.indexOf("?");
  if (at < 0 || !/\b(relatives?|family members?)\b/.test(t.slice(0, at))) return t;
  const list = DEFINITION_RE.exec(t.slice(at + 1).trim())?.[1];
  const pure = list !== undefined && list.split(/[\s/]+/).every((w) => KIN.has(w.replace(/[.]+$/, "")));
  return pure ? t.slice(0, at) : t;
}

export function classifySetupQuestion(label: string, answers?: Pick<CandidateAnswers, "setup" | "certificationNames">): SetupQuestion | null {
  const t = withoutDefinition(setupText(label));
  if (t === "" || t.length > 200 || NEGATED_RE.test(t)) return null;
  for (const [id, re] of SIMPLE) if (re.test(t)) return { id };
  for (const re of SCHEDULE_RES) {
    const list = re.exec(t)?.[1];
    if (list) return { id: "schedule", needs: scheduleNeeds(list) };
  }
  const led = LED_RES.map((re) => re.exec(t)).find((m) => m !== null);
  if (led) return { id: "ledProject", narrow: Boolean(led[1] || led[2]) };
  const named = namedQuestion(label, t);
  if (named) return named;
  const financial = FINANCIAL_RELATIVE_RE.exec(t)?.[1];
  // "Yes" to the saved three is only certain when all three are asked about; "no" answers any of them.
  if (financial) return { id: "relativeAtFinancialFirm", every: /trading/.test(financial) && /hedge/.test(financial) && /broker/.test(financial) };
  const asked = t.replace(PICK_HINT_RE, "");
  if (CLEARANCE_HELD_RE.test(asked)) return { id: "clearance", ask: "held" };
  if (CLEARANCE_LEVEL_RE.test(asked)) return { id: "clearance", ask: "level" };
  const clearance = asked.replace(IF_SO_RE, "");
  if (CLEARANCE_CURRENT_RE.test(clearance) && /\b(active|current|currently)\b/.test(clearance)) return { id: "clearance", ask: "current" };

  const relatives = RELATIVES_RE.exec(t);
  if (relatives) return NOT_AN_EMPLOYER_RE.test(relatives[1] ?? "") ? null : { id: "relativesAtEmployers" };

  const travel = TRAVEL_YESNO_RE.exec(t);
  if (travel) return { id: "travelPercent", ask: "yesno", percent: travel[1] === undefined ? null : Number(travel[1]) };
  if (TRAVEL_PERCENT_RE.test(t)) return { id: "travelPercent", ask: "percent", percent: null };

  const degree = DEGREE_RE.exec(t)?.[1];
  if (degree) {
    const level = degree.startsWith("associate") ? "associate" : degree.startsWith("bachelor") ? "bachelor" : degree.startsWith("master") ? "master" : "doctorate";
    return { id: "completedDegree", level };
  }

  // Technology and certification questions only count when they name something the user typed in, exactly.
  const technologies = answers?.setup?.technologies ?? [];
  for (const [ask, re] of TECH_PATTERNS) {
    const m = re.exec(t);
    if (!m) continue;
    const named = (m[ask === "atLeast" ? 2 : 1] ?? "").trim();
    const hit = technologies.find((x) => techKey(x.name) === named);
    if (hit) return ask === "atLeast" ? { id: "technologies", name: hit.name, ask, min: Number(m[1]) } : { id: "technologies", name: hit.name, ask };
  }

  if (CERT_LIST_RE.test(t)) return { id: "certifications", name: null };
  const cert = CERT_HELD_RE.exec(t)?.[1];
  const held = cert ? (answers?.certificationNames ?? []).find((c) => techKey(c).replace(/ (certification|certificate)$/, "") === cert) : undefined;
  return held ? { id: "certifications", name: held } : null;
}

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** What is saved for exactly this name, as posted ("4", "yes"); null = nothing. */
export function namedValue(q: NamedQuestion, facts: SetupFacts): string | null {
  if (q.id === "ratings") return facts.ratings.find((x) => sameName(x.name, q.name))?.level.toString() ?? null;
  const yes = q.id === "industries" ? facts.industries.find((x) => x.name === q.name)?.yes : facts.startMonths.find((x) => x.month === q.month && x.fullTime === q.fullTime)?.yes;
  return yes === undefined ? null : yes ? "yes" : "no";
}

/** The facts with this one answered; null when the answer is not one it takes. The other rows stay. */
export function withNamed(q: NamedQuestion, posted: string, facts: SetupFacts): SetupFacts | null {
  if (q.id === "ratings") {
    return /^[1-5]$/.test(posted) ? { ...facts, ratings: [...facts.ratings.filter((x) => !sameName(x.name, q.name)), { name: q.name, level: Number(posted) }] } : null;
  }
  if (posted !== "yes" && posted !== "no") return null;
  const yes = posted === "yes";
  if (q.id === "industries") return { ...facts, industries: [...facts.industries.filter((x) => x.name !== q.name), { name: q.name, yes }] };
  return { ...facts, startMonths: [...facts.startMonths.filter((x) => x.month !== q.month || x.fullTime !== q.fullTime), { month: q.month, fullTime: q.fullTime, yes }] };
}

/** "How many years of experience with X", whatever X is. */
const NAMED_YEARS_RE = /\byears of (?:\S+ )*?experience (?:do you have )?(?:with|in|using) |\bhow many years of .+ experience do you have\b/;
export const asksNamedYears = (label: string): boolean => NAMED_YEARS_RE.test(setupText(label));

/** A question about the user's own facts that no model may guess at, whether or not it is answered yet. */
export function isSetupFactQuestion(label: string): boolean {
  const t = setupText(label);
  if (classifySetupQuestion(label)) return true;
  // Named technologies and certifications are not known here: any such wording is the user's fact.
  return (
    !NEGATED_RE.test(t) &&
    (asksNamedYears(label) || CERT_HELD_RE.exec(t)?.[0].match(/\b(certification|certificate)$/) != null)
  );
}

/** `text` then its other spellings, matched exactly against options; `yesNo`; or a years range. */
export type SetupAnswer =
  | { yesNo: boolean }
  | { exact: string[] }
  | { travel: { percent: number; yes?: boolean }; exact?: string[] }
  /** 1 to 5; `scale`: the wording itself says so. */
  | { rating: number; scale: boolean }
  | { years: number; text: string; option: (options: readonly string[]) => string | null };

const yesNo = (v: boolean | null | undefined): SetupAnswer | undefined => (v === null || v === undefined ? undefined : { yesNo: v });

const NOTICE: Readonly<Record<number, string[]>> = {
  0: ["Immediately", "None", "No notice period", "0 days", "Available immediately"],
  7: ["1 week", "One week", "7 days"],
  14: ["2 weeks", "Two weeks", "14 days"],
  21: ["3 weeks", "Three weeks", "21 days"],
  28: ["4 weeks", "Four weeks", "28 days"],
  30: ["30 days", "1 month", "One month"],
  60: ["60 days", "2 months", "Two months"],
  90: ["90 days", "3 months", "Three months"],
};

const ARRANGEMENT: Readonly<Record<string, string[]>> = {
  REMOTE: ["Remote", "Fully remote"],
  HYBRID: ["Hybrid"],
  ONSITE: ["On-site", "Onsite", "In office", "In-office", "In person"],
};

export const CLEARANCE_TEXT: Readonly<Record<string, string[]>> = {
  none: ["None", "No clearance", "No security clearance", "I do not have a clearance", "N/A"],
  public_trust: ["Public Trust"],
  secret: ["Secret"],
  top_secret: ["Top Secret", "TS"],
  ts_sci: ["TS/SCI", "Top Secret/SCI", "Top Secret / SCI", "TS SCI"],
};

const DEGREE_RANK = { high_school: 0, associate: 1, bachelor: 2, master: 3, doctorate: 4 } as const;

export function setupAnswer(q: SetupQuestion, a: CandidateAnswers): SetupAnswer | undefined {
  const s = a.setup;
  switch (q.id) {
    case "preferredName":
      return s?.preferredName ? { exact: [s.preferredName] } : undefined;
    case "nightShifts":
    case "weekends":
    case "holidays":
    case "overtime":
    case "onCall":
    case "driversLicense":
    case "reliableTransport":
    case "reliableInternet":
    case "needsRelocationAssistance":
    case "openToContract":
    case "openToPartTime":
    case "openToInternship":
    case "currentlyEmployed":
    case "contactCurrentEmployer":
    case "currentlyEnrolled":
    case "workedForGovernment":
    case "debarred":
    case "otherPaidWork":
    case "livedInUsThreeOfFive":
      return yesNo(s?.[q.id]);
    case "eveningsAndWeekends":
      // Both, or the user says which: "no" to one half is not "no" to the question.
      return s?.nightShifts && s.weekends ? { yesNo: true } : undefined;
    case "schedule":
      // A "no" to one part is the user's to explain: only a full yes is filled.
      return q.needs.length > 0 && q.needs.every((fact) => s?.[fact] === true) ? { yesNo: true } : undefined;
    case "relativeAtFinancialFirm": {
      const has = s?.relativeAtFinancialFirm;
      return has === false ? { yesNo: false } : has === true && q.every ? { yesNo: true } : undefined;
    }
    case "ledProject":
      return s?.ledProject === false ? { yesNo: false } : s?.ledProject === true && !q.narrow ? { yesNo: true } : undefined;
    case "ratings": {
      const level = s?.ratings.find((x) => x.name.toLowerCase() === q.name.toLowerCase())?.level;
      return level === undefined ? undefined : { rating: level, scale: q.scale };
    }
    case "industries": {
      const has = s?.industries.find((x) => x.name === q.name)?.yes;
      // Some experience need not be work: only "no" answers both questions.
      return has === false ? { yesNo: false } : has === true && !q.worked ? { yesNo: true } : undefined;
    }
    case "startMonths":
      return yesNo(s?.startMonths.find((x) => x.month === q.month && x.fullTime === q.fullTime)?.yes);
    case "relativesAtEmployers":
      // "Yes" could be any employer, so only "no" answers it.
      return s?.relativesAtEmployers === false ? { yesNo: false } : undefined;
    case "travelPercent": {
      const max = s?.travelPercent;
      if (max === null || max === undefined) return undefined;
      if (q.ask === "percent") return { travel: { percent: max }, exact: [`${max}%`, `Up to ${max}%`] };
      if (q.percent !== null) return { yesNo: max >= q.percent };
      // Whether "yes" alone is honest; an option that names a share is picked by the saved percent either way.
      return { travel: { percent: max, ...(max === 0 ? { yes: false } : max >= 25 ? { yes: true } : {}) } };
    }
    case "completedDegree": {
      const held = s?.highestCompletedEducation;
      return held ? { yesNo: DEGREE_RANK[held] >= DEGREE_RANK[q.level] } : undefined;
    }
    case "certifications": {
      if (q.name !== null) return { yesNo: true };
      const all = a.certificationNames ?? [];
      return all.length > 0 ? { exact: [all.join(", ")] } : undefined;
    }
    case "technologies": {
      const years = s?.technologies.find((x) => x.name === q.name)?.years;
      if (years === undefined) return undefined;
      if (q.ask === "atLeast") return { yesNo: years >= (q.min ?? 0) };
      if (q.ask === "professional") return { yesNo: years > 0 };
      // "Any experience" may count school work, which the saved years do not: only "yes" is certain.
      if (q.ask === "experience") return years > 0 ? { yesNo: true } : undefined;
      const months = Math.round(years * 12);
      if (months === 0) return { years, text: "0", option: (options) => options.find((o) => /^(0|none|no experience|0 years)$/i.test(o.trim())) ?? null };
      return { years, text: yearsText(months), option: (options) => yearsOption(months, options) };
    }
    case "noticePeriod": {
      const days = a.noticePeriodDays;
      if (days === undefined) return undefined;
      return { exact: NOTICE[days] ?? [`${days} days`] };
    }
    case "workArrangement": {
      const exact = a.remotePreference ? ARRANGEMENT[a.remotePreference] : undefined;
      return exact ? { exact } : undefined;
    }
    case "clearance": {
      const level = a.clearanceLevel;
      if (!level) return undefined;
      if (q.ask === "level") return { exact: CLEARANCE_TEXT[level] ?? [] };
      if (q.ask === "current") return level === "none" ? { yesNo: false } : undefined;
      // A public trust is not usually called a clearance: the user says.
      return level === "public_trust" ? undefined : { yesNo: level !== "none" };
    }
  }
}
