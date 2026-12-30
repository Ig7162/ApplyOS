/**
 * Where each number and technology in a tailored bullet comes from. Pure. The backing rules are the linter's: numbers
 * from the bullet or its impact fact; technologies from those or the project's own list (see bulletBacking). Fails
 * closed: a claim nothing shows is never reported as verified, whatever the lint report says.
 */
import { bulletBacking, type SourceEntry, type SourceResume } from "./resume-facts";
import { backedNumbers, type LintIssue } from "./resume-lint";
import { numbersIn } from "./resume-numbers";
import type { TailoredBullet, TailoredResume } from "./resume-tailor";
import { vagueInBullet } from "./vague-claims";
import { containsWord, findTerm, isSupported, mentions, normalizeText, termsIn, type Term } from "./resume-terms";

export type ClaimSource = "bullet" | "impact" | "project";

export const SOURCE_LABELS: Record<ClaimSource, string> = {
  bullet: "your bullet",
  impact: "its impact fact",
  project: "the project's technology list",
};

export interface Claim {
  kind: "number" | "technology";
  value: string;
  /** Empty = nothing backs it for this bullet. */
  sources: { from: ClaimSource; /** The wording there that implies it (GitHub Actions for CI/CD). */ via?: string }[];
}

/**
 * verified: no error and every claim is backed. yours: the unbacked claims are words the user typed. fix: a lint error.
 * check: something the model wrote that the current data does not show (the profile changed since the draft).
 * claimed: flagged, and the user confirmed it as their own claim. Never counted as verified.
 */
export type BulletStatus = "verified" | "yours" | "claimed" | "fix" | "check";

export interface BulletCheck {
  status: BulletStatus;
  claims: Claim[];
  /** The profile bullet this was written from is no longer what it was. */
  sourceChanged: boolean;
  /** Phrases the bullet it was written from does not show: for the user to judge. Every number can be right beside one. */
  says: string[];
}

export interface Verification {
  /** Keyed `<entryId>:<source>`. */
  bullets: Record<string, BulletCheck>;
  /** How many claims need a look, skills and resume-wide errors included. */
  needsLook: number;
  /** Where the first one is: a bullet key, or "general" for skills and resume-wide findings. */
  first: string | null;
  /** Flagged claims the user confirmed as their own. */
  ownClaims: number;
  /** Lines with wording that says more than the bullet they were written from. */
  saysMore: number;
  /** Every number and technology is backed, nothing rests on the user's confirmation, and no line says more than its own bullet. */
  allVerified: boolean;
}

/** Technologies the text names: the vocabulary, plus listed names it does not know. "GitHub Actions" is not also "GitHub". */
function technologiesIn(text: string, listed: string[]): string[] {
  const names = [...new Set([...termsIn(text).map((t) => t.name), ...listed.filter((w) => !findTerm(w) && containsWord(text, w))])];
  return names.filter((name) => {
    const term = findTerm(name) ?? { name };
    const longer = names.filter((other) => other !== name && containsWord(other, name));
    if (longer.length === 0) return true;
    const rest = longer.reduce((t, other) => normalizeText(t).split(new RegExp(other.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i")).join(" "), text);
    return mentions(rest, term);
  });
}

function technologySources(name: string, parts: [ClaimSource, string][]): Claim["sources"] {
  const term: Term | undefined = findTerm(name);
  return parts.flatMap(([from, text]): Claim["sources"] => {
    if (!term) return containsWord(text, name) ? [{ from }] : [];
    if (!isSupported(term, text)) return [];
    if ([term.name, ...(term.aliases ?? [])].some((w) => containsWord(text, w))) return [{ from }];
    const via = term.impliedBy?.find((other) => isSupported(findTerm(other) ?? { name: other }, text));
    return [{ from, ...(via ? { via } : {}) }];
  });
}

function claimsOf(text: string, entry: SourceEntry | undefined, index: number, listed: string[]): Claim[] {
  const from = entry?.bullets[index];
  const own = from ? backedNumbers(from.text) : new Set<string>();
  const impact = from ? backedNumbers(from.impact) : new Set<string>();
  const numbers = [...new Set(numbersIn(text))].map((value): Claim => ({
    kind: "number",
    value,
    sources: [...(own.has(value) ? [{ from: "bullet" as const }] : []), ...(impact.has(value) ? [{ from: "impact" as const }] : [])],
  }));
  // The same strings bulletBacking joins, kept apart so each claim can say which one shows it.
  const parts: [ClaimSource, string][] =
    entry && from && bulletBacking(entry, index)
      ? [["bullet", from.text], ["impact", from.impact], ["project", "company" in entry ? "" : entry.technologies.join("\n")]]
      : [];
  const technologies = technologiesIn(text, listed).map((value): Claim => ({ kind: "technology", value, sources: technologySources(value, parts) }));
  return [...numbers, ...technologies];
}

/** What a finding is about, so one claim reported by both the linter and this file counts once. */
const subject = (issue: LintIssue) => /"([^"]+)"/.exec(issue.message)?.[1] ?? issue.message;

function checkBullet(bullet: TailoredBullet, entry: SourceEntry | undefined, issues: LintIssue[], listed: string[]): BulletCheck & { count: number } {
  const sourceChanged = entry?.bullets[bullet.source]?.text !== bullet.original;
  // A changed profile may have put a different bullet at this index: it backs nothing here.
  const claims = claimsOf(bullet.text, sourceChanged ? undefined : entry, bullet.source, listed);
  const confirmed = new Set(issues.filter((i) => i.confirmed).map(subject));
  const unbacked = claims.filter((c) => c.sources.length === 0 && !confirmed.has(c.value));
  const errors = issues.filter((i) => i.severity === "error");
  const typed = issues.filter((i) => i.severity === "warning" && !i.confirmed && (i.code === "unsupported_number" || i.code === "unsupported_tech"));
  const wrote = (c: Claim) => (c.kind === "number" ? numbersIn(bullet.modelText).includes(c.value) : containsWord(bullet.modelText, c.value) || mentions(bullet.modelText, findTerm(c.value) ?? { name: c.value }));
  const status: BulletStatus =
    errors.length > 0 ? "fix" : sourceChanged || unbacked.some(wrote) ? "check" : confirmed.size > 0 ? "claimed" : unbacked.length > 0 || typed.length > 0 ? "yours" : "verified";
  const subjects = new Set([...unbacked.map((c) => c.value), ...[...errors, ...typed].map(subject)]);
  return { status, claims, sourceChanged, says: vagueInBullet(bullet.text, bullet.original), count: status === "verified" ? 0 : status === "claimed" ? subjects.size : Math.max(1, subjects.size) };
}

export function verifyClaims(content: TailoredResume, source: SourceResume, issues: LintIssue[]): Verification {
  const entries = [...source.experience, ...source.projects];
  const listed = [...new Set([...source.skills.flatMap((s) => s.keywords), ...entries.flatMap((e) => e.technologies)])];
  const bullets: Record<string, BulletCheck> = {};
  // Skills and resume-wide errors sit above the bullets on screen, so they come first.
  let needsLook = issues.filter((i) => i.severity === "error" && (i.at === undefined || i.at === "skills")).length;
  let saysMore = 0;
  let first: string | null = needsLook > 0 ? "general" : null;
  for (const entry of [...content.experience, ...content.projects]) {
    const from = entries.find((e) => e.id === entry.id);
    for (const bullet of entry.bullets) {
      const at = `${entry.id}:${bullet.source}`;
      const { count, ...check } = checkBullet(bullet, from, issues.filter((i) => i.at === at), listed);
      bullets[at] = check;
      if (check.says.length > 0) saysMore += 1;
      needsLook += count;
      if (count > 0) first ??= at;
    }
  }
  const ownClaims = new Set(issues.filter((i) => i.confirmed).map((i) => `${i.at}:${subject(i)}`)).size;
  return { bullets, needsLook, first, ownClaims, saysMore, allVerified: needsLook === 0 && ownClaims === 0 && saysMore === 0 };
}

/** The draft's one-line status. It names what was checked: nothing here can tell whether a sentence is true. */
export function verificationLabel({ needsLook, ownClaims, saysMore }: Pick<Verification, "needsLook" | "ownClaims" | "saysMore">): string {
  if (needsLook > 0) return `${needsLook} ${needsLook === 1 ? "claim needs" : "claims need"} a look`;
  if (saysMore > 0) return `${saysMore} ${saysMore === 1 ? "line says" : "lines say"} more than yours: check ${saysMore === 1 ? "it" : "them"}`;
  if (ownClaims > 0) return `Numbers and tools match your profile, with ${ownClaims} of your own claims`;
  return "✓ Numbers and tools match your profile";
}
