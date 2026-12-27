/**
 * "Job-fit simulator": how a quick recruiter skim would likely read a resume against one posting, and the one most
 * useful honest change. Pure rules, no model, no score. A missing skill is only ever reported as a gap: a fix may only
 * surface what the candidate's own data already shows. Inputs are personal data: never log them.
 */
import { extractMinYears } from "./job-experience";
import { extractJobSignals } from "./job-signals";
import type { SourceResume } from "./resume-facts";
import { hasNumber } from "./resume-numbers";
import type { TailoredResume } from "./resume-tailor";
import { containsWord, findTerm, isCompanyName, isSupported, mentions, termsIn, type Term } from "./resume-terms";

/** What is printed, in the order the resume template prints it. */
export interface SimResume {
  name: string;
  education: string[];
  experience: { title: string; company: string; dates: string; bullets: string[] }[];
  projects: { name: string; bullets: string[] }[];
  skills: { name: string; keywords: string[] }[];
}

export interface FitSimInput {
  resume: SimResume;
  /** The candidate's own data: the only thing a fix may draw on. */
  evidence: SourceResume;
  posting: string;
  /** Job title, when known. */
  title: string | null;
  company: string;
  experienceMonths: number;
  needsSponsorship: boolean;
  willingToRelocate: boolean;
  cities: readonly string[];
}

export type FitStatus = "pass" | "warn" | "fail";
export type FitItemId = "title" | "skills" | "years" | "location" | "authorization" | "impact" | "coverage" | "readability";

export interface FitItem {
  id: FitItemId;
  label: string;
  status: FitStatus;
  reason: string;
}

export interface SkimLine {
  kind: "name" | "education" | "role" | "bullet" | "skills";
  text: string;
}

export type FixKind = "move_bullet" | "add_skill" | "lead_with_number" | "record_number" | "strengthen_bullet" | "ask_number" | "gap" | "none";

export interface Fix {
  kind: FixKind;
  text: string;
  /** The posting term the fix surfaces; absent for wording fixes. */
  term?: string;
  /** The bullet the fix is about, as printed. */
  bullet?: string;
  /** For `record_number`: the result the user recorded. */
  impact?: string;
}

export interface FitSim {
  items: FitItem[];
  skim: SkimLine[];
  takeaway: string[];
  /** Asked for and not shown anywhere in the candidate's data. */
  gaps: { name: string; preferred: boolean }[];
  fix: Fix;
}

export const SKIM_BULLETS = 2;
const LONG_BULLET = 200;

export function simResumeFromSource(source: SourceResume): SimResume {
  return {
    name: source.basics.fullName,
    education: source.education.map((e) => [[e.degree, e.field].filter(Boolean).join(" "), e.institution].filter(Boolean).join(", ")),
    experience: source.experience.map((e) => ({ title: e.title, company: e.company, dates: e.dates, bullets: e.bullets.map((b) => b.text) })),
    projects: source.projects.map((p) => ({ name: p.name, bullets: p.bullets.map((b) => b.text) })),
    skills: source.skills,
  };
}

export function simResumeFromTailored(name: string, t: TailoredResume): SimResume {
  return {
    name,
    education: t.education.map((e) => [[e.degree, e.field].filter(Boolean).join(" "), e.institution].filter(Boolean).join(", ")),
    experience: t.experience.map((e) => ({ title: e.title, company: e.company, dates: e.dates, bullets: e.bullets.map((b) => b.text) })),
    projects: t.projects.map((p) => ({ name: p.name, bullets: p.bullets.map((b) => b.text) })),
    skills: t.skills,
  };
}

/* -------------------------------- skim path ------------------------------- */

/** The lines the eye is assumed to land on: name, education, each role with its first bullets, and the skills lines. */
export function skimPath(resume: SimResume): SkimLine[] {
  const roles =
    resume.experience.length > 0
      ? resume.experience.map((e) => ({ head: `${e.title}, ${e.company} (${e.dates})`, bullets: e.bullets }))
      : resume.projects.map((p) => ({ head: p.name, bullets: p.bullets }));
  return [
    { kind: "name", text: resume.name },
    ...resume.education.slice(0, 1).map((text): SkimLine => ({ kind: "education", text })),
    ...roles.flatMap((r): SkimLine[] => [{ kind: "role", text: r.head }, ...r.bullets.slice(0, SKIM_BULLETS).map((text): SkimLine => ({ kind: "bullet", text }))]),
    ...resume.skills.filter((s) => s.keywords.length > 0).map((s): SkimLine => ({ kind: "skills", text: `${s.name}: ${s.keywords.join(", ")}` })),
  ];
}

const printedText = (r: SimResume): string =>
  [
    ...r.education,
    ...r.experience.flatMap((e) => [e.title, ...e.bullets]),
    ...r.projects.flatMap((p) => [p.name, ...p.bullets]),
    ...r.skills.flatMap((s) => [s.name, ...s.keywords]),
  ].join("\n");

/* ------------------------------ what is asked ----------------------------- */

export interface Requirement {
  /** Any one of these satisfies it ("Java or Python"). */
  names: string[];
  preferred: boolean;
}

const SOFT_HEADING = /\b(preferred|nice[- ]to[- ]haves?|bonus|desired|pluse?s)\b/i;
const HARD_HEADING = /\b(requirements?|required|qualifications|must[- ]haves?|responsibilities|what you|you have|you'll|about the role|minimum|basic)\b/i;
const SOFT_INLINE = /\b(preferred|nice to have|a plus|bonus|ideally|desirable)\b/i;
const ANY_OF = /\b(?:one|any)(?: or more)? of\b|\bsuch as\b|\be\.g\.|\bor (?:similar|equivalent)\b/i;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Terms of one sentence, grouped where the wording offers a choice. */
function choices(segment: string, terms: Term[]): string[][] {
  if (terms.length < 2) return terms.map((t) => [t.name]);
  if (ANY_OF.test(segment)) return [terms.map((t) => t.name)];
  const found = terms
    .map((t) => {
      const spellings = [t.name, ...(t.aliases ?? [])].map(escapeRe).join("|");
      const m = new RegExp(`(?<![A-Za-z0-9+#])(?:${spellings})(?![A-Za-z0-9+#])`, "i").exec(segment);
      return { name: t.name, start: m?.index ?? -1, end: (m?.index ?? -1) + (m?.[0].length ?? 0) };
    })
    .sort((a, b) => a.start - b.start);
  const groups: { names: string[]; end: number; or: boolean }[] = [];
  for (const f of found) {
    const last = groups[groups.length - 1];
    const gap = last && f.start >= 0 ? segment.slice(last.end, f.start) : null;
    if (last && gap !== null && /^\s*(?:,\s*)?(?:(?:or|and\/or)\s+)?$|^\s*\/\s*$/i.test(gap)) {
      last.names.push(f.name);
      last.end = f.end;
      last.or ||= /\bor\b|\//i.test(gap);
    } else groups.push({ names: [f.name], end: f.end, or: false });
  }
  return groups.flatMap((g) => (g.or ? [g.names] : g.names.map((n) => [n])));
}

/** The posting's technology asks, in the order they appear. The employer's own name is not one. */
export function requirements(posting: string, company: string): Requirement[] {
  const out: Requirement[] = [];
  let softSection = false;
  for (const line of posting.split("\n")) {
    const trimmed = line.trim().replace(/^[#*\s-]+|[*:\s]+$/g, "");
    if (trimmed.length < 60 && !/[.,;]/.test(trimmed)) {
      if (SOFT_HEADING.test(trimmed)) softSection = true;
      else if (HARD_HEADING.test(trimmed)) softSection = false;
    }
    for (const segment of line.split(/(?<=[.;!?])\s+(?=[A-Z])/)) {
      const terms = termsIn(segment).filter((t) => !isCompanyName(t.name, company));
      const preferred = softSection || SOFT_INLINE.test(segment);
      for (const names of choices(segment, terms)) out.push({ names, preferred });
    }
  }
  // Required beats preferred, a single ask beats a choice containing it, and repeats go.
  const singles = new Set(out.filter((r) => r.names.length === 1 && !r.preferred).map((r) => r.names[0]));
  const seen = new Map<string, Requirement>();
  for (const r of out) {
    if (r.names.length > 1 && r.names.some((n) => singles.has(n))) continue;
    const key = [...r.names].sort().join("|");
    const prior = seen.get(key);
    if (!prior) seen.set(key, { ...r });
    else prior.preferred &&= r.preferred;
  }
  return [...seen.values()];
}

/** seen: written on the skim path. buried: written lower down. unwritten: the data backs it, the words are not there. */
export type Visibility = "seen" | "buried" | "unwritten" | "gap";

interface Entry {
  label: string;
  text: string;
}

/** Only work, projects, skills, education and certifications: a title, employer or summary never backs a skill. */
function evidenceEntries(s: SourceResume): Entry[] {
  const own = (e: SourceResume["experience"][number] | SourceResume["projects"][number]) =>
    [...e.technologies, ...e.bullets.flatMap((b) => [b.text, b.impact])].join("\n");
  return [
    ...s.experience.map((e) => ({ label: `your work at ${e.company}`, text: own(e) })),
    ...s.projects.map((p) => ({ label: `your ${p.name} project`, text: own(p) })),
    { label: "your skills list", text: s.skills.flatMap((g) => g.keywords).join("\n") },
    { label: "your education", text: s.education.flatMap((e) => [e.degree ?? "", e.field ?? ""]).join("\n") },
    { label: "your certifications", text: s.certifications.map((c) => c.name).join("\n") },
  ];
}

const term = (name: string): Term => ({ ...(findTerm(name) ?? { name }), caseSensitive: false });
const written = (text: string, r: Requirement) => r.names.some((n) => mentions(text, term(n)));

interface Judged extends Requirement {
  visibility: Visibility;
}

function judge(reqs: Requirement[], skim: string, printed: string, evidence: string): Judged[] {
  return reqs.map((r) => ({
    ...r,
    visibility: written(skim, r) ? "seen" : written(printed, r) ? "buried" : r.names.some((n) => isSupported(term(n), evidence)) ? "unwritten" : "gap",
  }));
}

const label = (r: Requirement) => r.names.join(" or ");
const list = (items: string[], max = 4) => (items.length > max ? `${items.slice(0, max).join(", ")} and ${items.length - max} more` : items.join(", "));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/* --------------------------------- rubric --------------------------------- */

const SENIOR = /\b(senior|sr|staff|principal|lead|manager|director|head of|architect|ii|iii|iv)\b/i;
const ROLE_WORDS: readonly RegExp[] = [
  /\b(engineer(ing)?|developer|programmer|swe|sde)\b/i, /\b(analyst)\b/i, /\b(scientist)\b/i, /\b(designer)\b/i,
  /\b(administrator|admin)\b/i, /\b(consultant)\b/i, /\b(tester|qa)\b/i, /\b(manager)\b/i,
];

function titleItem(input: FitSimInput): FitItem | null {
  const title = input.title?.trim();
  if (!title) return null;
  const item = (status: FitStatus, reason: string): FitItem => ({ id: "title", label: "Title and level", status, reason });
  if (SENIOR.test(title.replace(/member of (the )?technical staff/i, "engineer"))) {
    return item("fail", `"${title}" reads as a senior or lead level; your resume shows ${plural(input.experienceMonths, "month")} of work.`);
  }
  const families = ROLE_WORDS.filter((re) => re.test(title.replace(/member of (the )?technical staff/i, "engineer")));
  const matches = (text: string) => families.some((re) => re.test(text));
  const [recent, ...older] = input.resume.experience;
  if (recent && matches(recent.title)) return item("pass", `Your latest title, ${recent.title}, reads like this role.`);
  const past = older.find((e) => matches(e.title));
  if (past) return item("warn", `Only an earlier title (${past.title}) reads like this role.`);
  if (/software|developer|engineer|programmer/i.test(title) && /computer|software|information/i.test(input.resume.education.join(" "))) {
    return item("warn", "No job title matches; your degree is the main signal for this role.");
  }
  return item("fail", recent ? `Your latest title, ${recent.title}, does not read like "${title}".` : "No work title on the page.");
}

function skillsItem(judged: Judged[]): FitItem | null {
  const required = judged.filter((r) => !r.preferred);
  if (required.length === 0) return null;
  const item = (status: FitStatus, reason: string): FitItem => ({ id: "skills", label: "Must-have skills in the skim", status, reason });
  const gaps = required.filter((r) => r.visibility === "gap");
  const hidden = required.filter((r) => r.visibility === "buried" || r.visibility === "unwritten");
  const seen = required.length - gaps.length - hidden.length;
  const of = `${seen} of ${required.length} seen.`;
  if (gaps.length > 0) return item("fail", `${of} Not in your data: ${list(gaps.map(label))}.`);
  if (hidden.length > 0) return item("warn", `${of} Easy to miss: ${list(hidden.map(label))}.`);
  return item("pass", `All ${required.length} appear on the lines a quick skim reads.`);
}

function yearsItem(input: FitSimInput): FitItem {
  const item = (status: FitStatus, reason: string): FitItem => ({ id: "years", label: "Years of experience", status, reason });
  const years = extractMinYears(input.posting);
  if (years === null || years === 0) return item("pass", "No minimum number of years found in the posting.");
  const have = plural(input.experienceMonths, "month");
  if (input.experienceMonths >= years * 12) return item("pass", `Asks for ${years}+ years; your dates add up to ${have}.`);
  const near = years <= 1 || years * 12 - input.experienceMonths <= 6;
  return item(near ? "warn" : "fail", `Asks for ${years}+ years; your dates add up to ${have}.`);
}

function locationItem(input: FitSimInput): FitItem {
  const item = (status: FitStatus, reason: string): FitItem => ({ id: "location", label: "Location", status, reason });
  const text = input.posting;
  const city = input.cities.find((c) => containsWord(text, c));
  if (city) return item("pass", `Mentions ${city}, one of your cities.`);
  if (/\bremote\b/i.test(text) && !/\b(not|no)\b[^.\n]{0,20}\bremote\b/i.test(text)) return item("pass", "Mentions remote work.");
  if (/\b(on[- ]?site|hybrid|in[- ]office|in the office|relocat\w*)\b/i.test(text)) {
    return input.willingToRelocate
      ? item("pass", "In person or hybrid; your profile says you will relocate.")
      : item("warn", "In person or hybrid, and none of your cities is named. Check where it is.");
  }
  return item("pass", "No on-site or relocation requirement found.");
}

function authorizationItem(input: FitSimInput): FitItem {
  const item = (status: FitStatus, reason: string): FitItem => ({ id: "authorization", label: "Work authorization", status, reason });
  const { noSponsorship } = extractJobSignals(input.posting);
  if (noSponsorship) {
    return input.needsSponsorship
      ? item("fail", "The posting says it will not sponsor, and your profile says you need sponsorship.")
      : item("pass", "Says no sponsorship; your profile does not ask for it.");
  }
  if (input.needsSponsorship) return item("warn", "You need sponsorship and no refusal was found; confirm before applying.");
  return item("pass", "No sponsorship or authorization flag found.");
}

const roleBullets = (r: SimResume) => (r.experience.length > 0 ? r.experience : r.projects).map((e) => e.bullets);

function impactItem(resume: SimResume): FitItem {
  const item = (status: FitStatus, reason: string): FitItem => ({ id: "impact", label: "Numbers in first bullets", status, reason });
  const first = roleBullets(resume).flatMap((b) => b.slice(0, SKIM_BULLETS));
  if (first.length === 0) return item("fail", "No bullets for a skim to read.");
  const counted = first.filter(hasNumber).length;
  const of = `${counted} of ${plural(first.length, "first bullet")} show a number`;
  if (counted === 0) return item("fail", `${of}.`);
  const lead = roleBullets(resume)[0]?.[0];
  if (lead && hasNumber(lead) && counted * 2 >= first.length) return item("pass", `${of}, including the very first.`);
  return item("warn", `${of}${lead && hasNumber(lead) ? "" : ", but not the very first one"}.`);
}

function coverageItem(input: FitSimInput, printed: string): FitItem | null {
  const terms = termsIn(input.posting).filter((t) => !isCompanyName(t.name, input.company));
  if (terms.length === 0) return null;
  const hit = terms.filter((t) => mentions(printed, { ...t, caseSensitive: false })).length;
  const share = hit / terms.length;
  return {
    id: "coverage",
    label: "Keyword coverage",
    status: share >= 0.7 ? "pass" : share >= 0.4 ? "warn" : "fail",
    reason: `${hit} of ${plural(terms.length, "technology keyword")} are written on the resume.`,
  };
}

const WEAK = /^(worked|working|responsible|helped|helping|assisted|assisting|participated|involved|tasked|duties|was|were|did|handled|used|utili[sz]ed)\b/i;
const IRREGULAR = /^(built|led|wrote|cut|drove|made|ran|set|rebuilt|rewrote|won|grew|taught|brought|sped|shrank|spun|oversaw|build|lead|write|design|develop|automate|maintain|engineer|architect|migrate|reduce|create|implement|ship)s?$/i;

const weakOpening = (bullet: string): boolean => {
  const first = /^[A-Za-z-]+/.exec(bullet.trim())?.[0] ?? "";
  return WEAK.test(bullet.trim()) || !(/ed$/i.test(first) || IRREGULAR.test(first));
};

function readabilityItem(resume: SimResume): FitItem | null {
  const first = roleBullets(resume).flatMap((b) => b.slice(0, SKIM_BULLETS));
  if (first.length === 0) return null;
  const long = first.filter((b) => b.length > LONG_BULLET).length;
  const weak = first.filter(weakOpening).length;
  const bad = first.filter((b) => b.length > LONG_BULLET || weakOpening(b)).length;
  const problems = [long ? `${long} too long to skim` : "", weak ? `${weak} without a strong opening verb` : ""].filter(Boolean).join(", ");
  return {
    id: "readability",
    label: "Easy to skim",
    status: bad === 0 ? "pass" : bad * 2 > first.length ? "fail" : "warn",
    reason: bad === 0 ? "First bullets are short and start with a verb." : `Of ${plural(first.length, "first bullet")}: ${problems}.`,
  };
}

/* --------------------------------- one fix -------------------------------- */

const quote = (bullet: string) => `"${bullet.length > 70 ? `${bullet.slice(0, 67).replace(/\s+\S*$/, "")}...` : bullet}"`;

/** A way to put a hidden requirement where the eye lands, using only what the data shows. Null = none. */
function surface(input: FitSimInput, r: Judged): Fix | null {
  const asks = `this job ${r.preferred ? "mentions" : "asks for"}`;
  for (const name of r.names) {
    const t = term(name);
    if (!isSupported(t, evidenceEntries(input.evidence).map((e) => e.text).join("\n"))) continue;
    for (const role of input.resume.experience) {
      const bullet = role.bullets.slice(SKIM_BULLETS).find((b) => mentions(b, t));
      if (bullet) return { kind: "move_bullet", term: name, bullet, text: `Move your bullet ${quote(bullet)} to the top of ${role.company}: ${asks} ${name}.` };
    }
    const backing = evidenceEntries(input.evidence).find((e) => mentions(e.text, t));
    if (backing) return { kind: "add_skill", term: name, text: `Add "${name}" to Skills: ${backing.label} shows it, and ${asks} it.` };
    for (const implier of t.impliedBy ?? []) {
      const via = evidenceEntries(input.evidence).find((e) => mentions(e.text, term(implier)));
      if (via) return { kind: "add_skill", term: name, text: `Use the words "${name}" in Skills: ${via.label} shows ${implier}, and ${asks} ${name}.` };
    }
  }
  return null;
}

function chooseFix(input: FitSimInput, judged: Judged[]): Fix {
  const hidden = judged.filter((r) => r.visibility === "buried" || r.visibility === "unwritten");
  // Words that are on the page (lower down) come before words that are only implied.
  const byStrength = [...hidden].sort((a, b) => Number(a.visibility === "unwritten") - Number(b.visibility === "unwritten"));
  for (const r of byStrength.filter((x) => !x.preferred)) {
    const fix = surface(input, r);
    if (fix) return fix;
  }

  const roles = input.resume.experience.map((e) => ({ name: e.company, bullets: e.bullets }));
  const all = roles.length > 0 ? roles : input.resume.projects;
  const top = all[0];
  if (top?.bullets[0] && !hasNumber(top.bullets[0])) {
    const better = top.bullets.slice(1).find(hasNumber);
    if (better) return { kind: "lead_with_number", bullet: better, text: `Move your bullet ${quote(better)} to the top of ${top.name}: it opens with a measured result.` };
  }
  // A number the user recorded as a bullet's impact but that the printed bullet does not carry.
  for (const entry of [...input.evidence.experience, ...input.evidence.projects]) {
    for (const b of entry.bullets) {
      const shown = all.some((r) => r.bullets.slice(0, SKIM_BULLETS).includes(b.text));
      if (shown && b.impact && hasNumber(b.impact) && !hasNumber(b.text)) {
        return { kind: "record_number", bullet: b.text, impact: b.impact, text: `Add the result you recorded (${quote(b.impact)}) to your bullet ${quote(b.text)}.` };
      }
    }
  }

  for (const r of byStrength.filter((x) => x.preferred)) {
    const fix = surface(input, r);
    if (fix) return fix;
  }

  const first = all.flatMap((r) => r.bullets.slice(0, SKIM_BULLETS));
  const weak = first.find(weakOpening);
  if (weak) return { kind: "strengthen_bullet", bullet: weak, text: `Start ${quote(weak)} with a verb that says what you did.` };
  const long = first.find((b) => b.length > LONG_BULLET);
  if (long) return { kind: "strengthen_bullet", bullet: long, text: `Shorten ${quote(long)} to about two lines so it can be read at a glance.` };
  const bare = first.find((b) => !hasNumber(b));
  if (bare) return { kind: "ask_number", bullet: bare, text: `If you know a real result for ${quote(bare)}, add it. If you don't, leave it without a number.` };

  const gap = judged.find((r) => r.visibility === "gap" && !r.preferred);
  if (gap) {
    return { kind: "gap", text: `Nothing in your data shows ${label(gap)}, so don't add it. A small project that really uses it would close the gap.` };
  }
  return { kind: "none", text: "No single change stands out. Leave the resume as it is." };
}

export function simulateFit(input: FitSimInput): FitSim {
  const skim = skimPath(input.resume);
  // An employer's name on a role line is seen but is not a skill, so role lines count by their title only.
  const titles = input.resume.experience.map((e) => e.title);
  const skimText = [...titles, ...skim.filter((l) => l.kind !== "name" && l.kind !== "role").map((l) => l.text)].join("\n");
  const printed = printedText(input.resume);
  const evidence = evidenceEntries(input.evidence).map((e) => e.text).join("\n");
  const judged = judge(requirements(input.posting, input.company), skimText, printed, evidence);

  const items = [
    titleItem(input),
    skillsItem(judged),
    yearsItem(input),
    locationItem(input),
    authorizationItem(input),
    impactItem(input.resume),
    coverageItem(input, printed),
    readabilityItem(input.resume),
  ].filter((i): i is FitItem => i !== null);

  const recent = input.resume.experience[0];
  const noticed = termsIn(skimText).filter((t) => !isCompanyName(t.name, input.company)).map((t) => t.name);
  const bullets = skim.filter((l) => l.kind === "bullet");
  const missed = judged.filter((r) => !r.preferred && r.visibility !== "seen").map(label);
  const takeaway = [
    recent ? `${recent.title} at ${recent.company}.` : "No work experience on the page.",
    ...(input.resume.education[0] ? [`${input.resume.education[0]}.`] : []),
    noticed.length > 0 ? `Technologies noticed: ${list(noticed, 8)}.` : "No technology names noticed.",
    ...(bullets.length > 0 ? [`${bullets.filter((b) => hasNumber(b.text)).length} of ${bullets.length} bullets read carry a number.`] : []),
    ...(missed.length > 0 ? [`Asked for but not noticed: ${list(missed)}.`] : []),
  ];

  return {
    items,
    skim,
    takeaway,
    gaps: judged.filter((r) => r.visibility === "gap").map((r) => ({ name: label(r), preferred: r.preferred })),
    fix: chooseFix(input, judged),
  };
}
