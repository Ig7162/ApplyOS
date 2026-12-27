/**
 * Claims about HOW the candidate has worked (remote teams, leading people, scale, on call ...) and about a degree not yet
 * finished. Pure. Such a phrase about their own past needs their own data to show it; what they want to do, and what the
 * company or role does, is not a claim. Patterns, not proof.
 */

interface Circumstance {
  claim: RegExp;
  /** What in the candidate's own words shows it. */
  backing: RegExp;
}

const PEOPLE = "(?:team|teams|people|engineers|developers|interns?|students|members|peers|group|squad|volunteers)";

const CIRCUMSTANCES: readonly Circumstance[] = [
  { claim: /\b(remote(ly)?|distributed|async(hronous(ly)?)?)[ -]+(team|teams|work|working|environment|setting|collaboration|colleagues|teammates)\b|\b(worked|working|collaborated|collaborating) (remotely|asynchronously)\b/i, backing: /\b(remote(ly)?|async(hronous(ly)?)?|distributed(?![ -]?(systems?|comput|cach|train|databas)))\b/i },
  { claim: /\btime[ -]?zones?\b/i, backing: /\btime[ -]?zones?\b/i },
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
  { claim: /\bopen[ -]source (contribut\w+|maintain\w+)\b|\b(contribut\w+|maintain\w+)\b[^.;]{0,30}\bopen[ -]source\b/i, backing: /\bopen[ -]source\b/i },
  { claim: /\b(written|wrote|writing|authored) (\w+ )?documentation\b|\bdocumentation for\b|\bhand[ -]?offs?\b/i, backing: /\b(document\w*|hand[ -]?offs?)\b/i },
];

/** What someone wants or will do, and what is said to or about the employer. */
const INTENT_RE =
  /\b(i( am|'m|’m)? (would|will|want|wish|hope|love|look(ing)?|excited|eager|keen|interested|drawn|aim\w*|plan\w*|intend\w*|ready)|i('d|’d|'ll|’ll)|look(ing)? forward|want to|would like|excit(es|ed|ing)|appeals?|interests me|opportunity to|chance to|you(r|rs)?\b|the (company|team|role|position)\b)/i;
/** The candidate's own past or standing. */
const OWN_RE =
  /\b(i|my|we|our)\b[^.]*?\b(\w+ed|built|led|ran|wrote|won|taught|made|grew|was|were|have|had|did|do|bring|am|experience|background|internship|work)\b|\b(experience|experienced|background|skilled) (in|with|working|at|of)\b|^(led|worked|collaborated|managed|mentored|built|wrote|coordinated|shipped|maintained)\b|\btaught me\b/i;

const DENIED_RE = /\b(not(?! only)|never|no(?: prior| direct| formal)? experience|haven['’]?t|hadn['’]?t|without|yet to)\b/i;

/** Clauses that can stand alone: "... , and I'm excited to" is judged apart from what came before it. */
const clauses = (text: string): string[] =>
  text.split(/(?<=[.!?])\s+|\n+|;|,?\s+(?=(?:and|but|so|which is why) (?:I\b|I['’]))|,\s+(?=I\b|I['’])/).map((c) => c.trim()).filter(Boolean);

/** A circumstance stated as the candidate's own that `own` (their bullets, projects, impacts, summary) does not show. */
export function unsupportedCircumstance(text: string, own: string): boolean {
  return clauses(text).some((clause) =>
    CIRCUMSTANCES.some(({ claim, backing }) => {
      const hit = claim.exec(clause);
      if (!hit || backing.test(own)) return false;
      const before = clause.slice(0, hit.index);
      // "I have not been on a distributed team" says they lack it.
      if (DENIED_RE.test(before.slice(-60))) return false;
      // "I want to work with distributed teams" is a wish; "I have led teams and want to" is still a claim.
      if (INTENT_RE.test(before) && !/\bi( have|'ve|’ve| had)\b|\bmy (experience|background|internship|time)\b/i.test(before)) return false;
      if (INTENT_RE.test(clause) && !OWN_RE.test(clause)) return false;
      return OWN_RE.test(clause) || /\bi\b|\bmy\b/i.test(clause);
    }),
  );
}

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
