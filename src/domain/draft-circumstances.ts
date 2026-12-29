/**
 * Claims about HOW the candidate has worked (remote teams, leading people, scale, on call ...) and about a degree not yet
 * finished. Pure. Such a phrase about their own past needs their own data to show it; what they want to do, and what the
 * company or role does, is not a claim. Saying they have NOT done something, or worked on-site, in person or alone, is a
 * claim like any other. Patterns, not proof.
 */
import { termsIn } from "./resume-terms";

interface Circumstance {
  claim: RegExp;
  /** What in the candidate's own words shows it: anywhere, or (a function) in what one line of them says. */
  backing: RegExp | ((own: string, clause: string, hit: string) => boolean);
}

const PLATFORMS: ReadonlyArray<RegExp> = [/\b(aws|amazon web services|ec2|lambda|ecs|fargate)\b/i, /\bazure\b/i, /\b(gcp|google cloud|cloud run)\b/i, /\bheroku\b/i, /\bvercel\b/i, /\bkubernetes\b/i];
const PLATFORM = "(?:aws|amazon web services|azure|gcp|google cloud|heroku|vercel|kubernetes|the cloud)";
const RUNS_RE = /\b(runs?|running|ran|host(s|ed|ing)?|deploy\w*|launch\w*|live|migrat\w*|provision\w*|serverless|infrastructure)\b/i;
const lines = (own: string): string[] => own.split(/\n+/);

/** A tool in a skills list does not show that anything runs on it: one line must say both. */
function showsHosting(own: string, _clause: string, hit: string): boolean {
  const named = PLATFORMS.filter((re) => re.test(hit));
  return lines(own).some((line) => RUNS_RE.test(line) && (named.length === 0 ? PLATFORMS.some((re) => re.test(line)) || /\bcloud\b/i.test(line) : named.every((re) => re.test(line))));
}

const API_RE = /\bapis?\b/i;
/** "Production-grade APIs" needs a line about production that is about APIs too. */
function showsProduction(own: string, clause: string): boolean {
  const about = termsIn(clause);
  const api = API_RE.test(clause);
  return lines(own).some((line) => /\b(production|enterprise)\b/i.test(line) && ((about.length === 0 && !api) || (api && API_RE.test(line)) || about.some((t) => termsIn(line).includes(t))));
}

/** What someone does with SQL beyond writing it: a question that lists such work is no backing for having done it. */
const SQL_WORK: readonly RegExp[] = [
  /\bquer(?:y|ies)\b[^.;]{0,30}\bjoins?\b|\bjoin(?:s|ed|ing)? (?:(?:multiple|several|many|related|the|two|\w+) )?tables\b|\b(?:sql|inner|outer|left|table) joins?\b/i,
  /\bwindow functions?\b/i, /\bstored procedures?\b/i, /\bcommon table expressions?\b|\bCTEs?\b/i,
  /\bquery (?:optimi[sz]ation|tuning)\b|\b(?:optimi[sz]\w*|tun(?:ed|ing)) (?:\w+ ){0,2}quer(?:y|ies)\b/i,
];

const PEOPLE = "(?:team|teams|people|engineers|developers|interns?|students|members|peers|group|squad|volunteers)";

const CIRCUMSTANCES: readonly Circumstance[] = [
  { claim: /\b(remote(ly)?|distributed|async(hronous(ly)?)?)[ -]+(team|teams|work|working|environment|setting|collaboration|colleagues|teammates)\b|\b(worked|working|collaborated|collaborating) (remotely|asynchronously)\b/i, backing: /\b(remote(ly)?|async(hronous(ly)?)?|distributed(?![ -]?(systems?|comput|cach|train|databas)))\b/i },
  { claim: /\btime[ -]?zones?\b/i, backing: /\btime[ -]?zones?\b/i },
  { claim: /\b(on[ -]?site|in[ -]person|in[ -]office|face[ -]to[ -]face)\b[^.;]{0,30}\b(roles?|internships?|jobs?|work|environment|setting|teams?|communication|collaboration)\b|\b(communication|collaboration|work(ed|ing)?|roles?|internships?|experience)\b[^.;]{0,50}\b(in[ -]person|on[ -]?site|in[ -]office|face[ -]to[ -]face)\b/i, backing: /\b(on[ -]?site|in[ -]person|in[ -]office|face[ -]to[ -]face)\b/i },
  { claim: /\b(work(ed|ing)?|built|did|developed|wrote)\b[^.;,]{0,30}\b(alone|by myself|on my own|solo|independently)\b/i, backing: /\b(alone|solo|independent\w*|by myself|on my own)\b/i },
  { claim: /\b(safety|mission|life)[ -]critical\b/i, backing: /\b(safety|mission|life)[ -]critical\b/i },
  { claim: new RegExp(`\\b(led|lead|leading|managed|managing|mentored|mentoring|supervised|supervising|coached|coaching|headed)\\b[^.;,]{0,40}\\b${PEOPLE}\\b|\\b(people|team) (management|leadership)\\b`, "i"), backing: /\b(led|lead|leader|leading|managed|manager|mentor\w*|supervis\w*|coach\w*|headed|captain|president|chair)\b/i },
  { claim: /\bon[ -]call\b/i, backing: /\bon[ -]call\b/i },
  { claim: /\b(millions?|billions?|thousands|hundreds of thousands) of (users|customers|people|requests|records|events|transactions)\b|\blarge[ -]scale\b|\bhigh[ -](traffic|volume|throughput)\b|\bat scale\b/i, backing: /\b(millions?|billions?|large[ -]scale|at scale|high[ -](traffic|volume|throughput))\b/i },
  { claim: /\b(start[ -]?ups?|enterprise)[ -](environment|setting|customers?|clients?|experience|team|culture)\b|\b(at|in) (a |an )?(fast[ -]paced )?start[ -]?up\b/i, backing: /\b(start[ -]?ups?|enterprise)\b/i },
  { claim: /\b(agile|scrum|kanban|sprints?)\b/i, backing: /\b(agile|scrum|kanban|sprints?)\b/i },
  { claim: /\bstakeholders?\b/i, backing: /\bstakeholders?\b/i },
  { claim: /\bcross[ -]functional\b/i, backing: /\bcross[ -]functional\b/i },
  { claim: /\bcustomer[ -]facing\b/i, backing: /\b(customer|client)s?\b/i },
  { claim: /\baward[ -]winning\b|\b(won|received|earned|awarded)\b[^.;]{0,40}\b(award|prize|competition|hackathon|scholarship)\b|\bdean'?s list\b/i, backing: /\b(award\w*|prize|won|winner|dean'?s list|scholarship)\b/i },
  { claim: /\b((several|many|multiple|numerous|a few|a couple of|a number of|two|three|four|five|six|seven|eight|ten)( \w+)? years|years|decades?|a decade) (of|working|building|writing|developing|in)\b/i, backing: /\b(several|many|multiple|over|\d+\+?) years\b/i },
  { claim: /\b(extensive(ly)?|deep|vast|in[ -]depth|proven|seasoned) (\w+ ){0,3}(experience|expertise|knowledge|track record|background|professional|engineer|developer)\b|\b(expert|expertise|mastery|specialist|veteran) (in|at|of|with)\b|\ban? expert\b/i, backing: /\b(extensive|expert\w*|in[ -]depth|proven|seasoned|specialist)\b/i },
  // "I've used Acme every day for years": the employer's product, and how the candidate knows it.
  { claim: /\b(used|using|followed|following|admired|loved|relied on|been (a|an) (\w+ )?(user|customer|fan|follower|subscriber))\b[^.;]{0,60}\b(for (years|months|a long time|a while|ages|as long as)|since|every day|daily|every week|regularly)\b|\b(am|['\u2019]m|been|as) an? (\w+ ){0,2}(user|customer|subscriber|follower) of\b|\b(long[- ]?time|daily|avid|regular|loyal) (user|customer|fan|follower|listener|reader|player)\b/i, backing: /\b(user|customer|fan|follower|subscriber) of\b/i },
  { claim: new RegExp(`\\b(?:runs?|running|ran|hosted|hosting|deployed|deploying|deploys?|launched)\\b[^.;,]{0,40}\\b(?:on|to|in|with|using)\\b[^.;,]{0,20}\\b${PLATFORM}\\b|\\b${PLATFORM}[ -](?:ready|hosted|deployed)\\b`, "i"), backing: showsHosting },
  { claim: /\b(production|enterprise)[ -](grade|ready|quality|level|scale)\b|\b(in|to|into) production\b|\bbattle[ -]tested\b/i, backing: showsProduction },
  ...SQL_WORK.map((claim) => ({ claim, backing: claim })),
  { claim: /\bopen[ -]source (contribut\w+|maintain\w+)\b|\b(contribut\w+|maintain\w+)\b[^.;]{0,30}\bopen[ -]source\b/i, backing: /\bopen[ -]source\b/i },
  { claim: /\b(written|wrote|writing|authored) (\w+ )?documentation\b|\bdocumentation for\b|\bhand[ -]?offs?\b/i, backing: /\b(document\w*|hand[ -]?offs?)\b/i },
];

/** What someone wants or will do, and what is said to or about the employer. */
const INTENT_RE =
  /\b(i( am|'m|’m)? (would|will|want|wish|hope|love|look(ing)?|excited|eager|keen|interested|happy to|glad to|willing|able to|open to|comfortable|available|drawn|aim\w*|plan\w*|intend\w*|ready)|i('d|’d|'ll|’ll)|look(ing)? forward|want to|would like|excit(es|ed|ing)|appeals?|interests me|opportunity to|chance to|you(r|rs)?\b|the (company|team|role|position)\b)/i;
/** The candidate's own past or standing. */
const OWN_RE =
  /\b(i|my|we|our)\b[^.]*?\b(\w+ed|built|led|ran|wrote|won|taught|made|grew|was|were|have|had|did|do|bring|am|experience|background|internship|work)\b|\b(experience|experienced|background|skilled) (in|with|working|at|of)\b|^(led|worked|collaborated|managed|mentored|built|wrote|coordinated|shipped|maintained)\b|\btaught me\b|^as an? (?!company|team|business|leader|startup)/i;

/** What the candidate says they have not done. "I have never been more excited" and "not only" are not that. */
const DENIAL_RE =
  /\b(?:i|i['’]ve)\b[^.;]{0,25}?\b(?:(?:have|had)(?: not|n['’]t)(?! only)|haven['’]t|hadn['’]t|(?:have|had) never(?! been (?:more|so))|never (?:worked|used|built|led|managed|had|done|deployed|written|been (?:on|in|part|a)\b)|(?:have|had) (?:yet to|no\b[^.;]{0,30}\bexperience)|lack(?:ed)? (?:direct |prior |formal |professional |hands[ -]on )?experience|(?:do not|don['’]t|did not|didn['’]t) (?:have\b[^.;]{0,30}\bexperience|work|use|build|lead)|(?:am|was) not (?:experienced|familiar))|\bi['’]ve (?:not(?! only)|never(?! been (?:more|so)))\b|\bmy (?:\w+ ){0,3}experience (?:has not|hasn['’]t|does not|doesn['’]t|did not|didn['’]t) includ/i;

/** Clauses that can stand alone: "... , and I'm excited to" is judged apart from what came before it. */
export const clauses = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+|\n+|;|,?\s+(?=(?:and|but|so|which is why) (?:I\b|I['’]))|,\s+(?=I\b|I['’])/).map((c) => c.trim()).filter(Boolean);

/** A circumstance stated as the candidate's own that `own` (their bullets, projects, impacts, summary) does not show. */
export function unsupportedCircumstance(text: string, own: string): boolean {
  const denied = DENIAL_RE.test(own);
  if (!denied && clauses(text).some((clause) => DENIAL_RE.test(clause))) return true;
  return clauses(text).some((clause) =>
    CIRCUMSTANCES.some(({ claim, backing }) => {
      const hit = claim.exec(clause);
      if (!hit || (backing instanceof RegExp ? backing.test(own) : backing(own, clause, hit[0]))) return false;
      return saidOfThemselves(clause, hit.index);
    }),
  );
}

/** Whether what stands at `index` of a clause is said of the candidate's own past, not of a wish or the employer. */
export function saidOfThemselves(clause: string, index: number): boolean {
  const before = clause.slice(0, index);
  // "I want to work with distributed teams" is a wish; "I have led teams and want to" is still a claim.
  if (INTENT_RE.test(before) && !/\bi( have|'ve|’ve| had)\b|\bmy ([\w-]+ ){0,5}(experience|background|internship|time|projects?)\b/i.test(before)) return false;
  if (INTENT_RE.test(clause) && !OWN_RE.test(clause)) return false;
  return OWN_RE.test(clause) || /\bi\b|\bmy\b/i.test(clause);
}

/** The circumstances a resume line states that `own` does not show, in the line's words. All of a resume line is a claim. */
export const circumstancesIn = (line: string, own: string): string[] =>
  CIRCUMSTANCES.flatMap(({ claim, backing }) => {
    const hit = claim.exec(line);
    return !hit || (backing instanceof RegExp ? backing.test(own) : backing(own, line, hit[0])) ? [] : [hit[0]];
  });

// ---------- a degree not yet finished ----------

export type DegreeLevel = "associate" | "bachelor" | "master" | "doctorate";

export interface Studies {
  level: DegreeLevel | null;
  done: boolean;
}

const LEVELS: ReadonlyArray<readonly [DegreeLevel, RegExp]> = [
  ["associate", /\bassociate['’]?s?\b|\bA\.A\.S?\.?|\bA\.S\.(?=\W|$)/],
  ["bachelor", /\b[Bb]achelor['’]?s?\b|\bB\.?S\.?c?\b|\bB\.S\.|\bB\.A\.|\bBA\b|\bBEng\b|\bundergraduate degree\b/],
  ["master", /\b[Mm]aster['’]?s\b|\bM\.S\.|\bM\.?Sc\b|\bMS\b(?! (?:Office|Excel|Word|SQL|Teams))|\bMBA\b|\bMEng\b|\b[Mm]aster of\b/],
  ["doctorate", /\bPh\.?D\b|\b[Dd]octorate\b/],
];

export const degreeLevel = (degree: string): DegreeLevel | null => LEVELS.find(([, re]) => re.test(degree))?.[0] ?? null;

/** Stated as held: "I have a ... degree", "with a BS in", "as a ... graduate". */
const HELD_RE =
  /\bI(?: have|'ve|’ve)? ?(?:have|hold|earned|completed|received|obtained|possess|graduated)\b[^.;]{0,60}|\b(?:[Ww]ith|[Hh]aving|[Hh]olding) (?:a |an |my )(?:[\w.'’]+ )?(?:degree|[Bb]achelor|[Mm]aster|B\.?S\b|B\.A\.|M\.S\.|BA\b|MS\b|Ph\.?D)[^.;]{0,50}|\bas an? [^.;]{0,40}\bgraduate\b/g;
const NOT_YET_RE = /\b(expected|expecting|pursuing|toward|working on|in progress|will|graduating|anticipated|candidate|student|currently|once|upon|by (?:spring|summer|fall|winter|january|may|june|august|december)|20\d\d)\b/i;

export function claimsUnfinishedDegree(text: string, studies: readonly Studies[]): boolean {
  if (!studies.some((s) => !s.done)) return false;
  // "B.S." would read as two sentences.
  const plain = text.replace(/\b([BMA])\.([SA])\.?/g, "$1$2").replace(/\bPh\.D\.?/g, "PhD");
  return clauses(plain).some((clause) => {
    if (NOT_YET_RE.test(clause)) return false;
    return [...clause.matchAll(HELD_RE)].some((m) => {
      const level = degreeLevel(m[0]);
      if (level) return !studies.some((s) => s.done && s.level === level);
      return /\bdegree\b|\bgraduate[ds]?\b/.test(m[0]) && !studies.some((s) => s.done);
    });
  });
}
