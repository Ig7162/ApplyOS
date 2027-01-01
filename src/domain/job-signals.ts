/**
 * Facts read once from a posting's text at sync time (the text itself is not stored), for the fit score.
 * Pure and conservative heuristics.
 */
import { z } from "zod";
import { CAUTION_CODES, cautionsIn } from "./posting-caution";

export const jobSignalsSchema = z.object({
  noSponsorship: z.boolean(),
  /** Only the SimplifyJobs list says this; such a role also counts as noSponsorship. */
  usCitizenOnly: z.boolean().optional(),
  entryLevel: z.boolean(),
  tech: z.array(z.string().max(30)).max(60),
  /** Warning signs found (domain/posting-caution.ts); left out when there are none. */
  caution: z.array(z.enum(CAUTION_CODES)).max(CAUTION_CODES.length).optional(),
});
export type JobSignals = z.infer<typeof jobSignalsSchema>;

/** Canonical name -> pattern. Bare "C", "R" and "Go" are left out: too many false hits in prose. */
const TECH: ReadonlyArray<readonly [string, string]> = [
  ["Java", "java"], ["JavaScript", "javascript|ecmascript"], ["TypeScript", "typescript"], ["Python", "python"], ["C++", "c\\+\\+"],
  ["C#", "c#"], [".NET", "\\.net|dotnet|asp\\.net"], ["Golang", "golang"], ["Rust", "rust"], ["Ruby", "ruby"], ["PHP", "php"],
  ["Swift", "swift"], ["Kotlin", "kotlin"], ["Scala", "scala"], ["SQL", "sql"], ["React", "react|react\\.js|reactjs"],
  ["Angular", "angular"], ["Vue", "vue|vue\\.js"], ["Next.js", "next\\.js|nextjs"], ["Node.js", "node\\.js|nodejs"], ["Django", "django"],
  ["Flask", "flask"], ["Spring", "spring boot|spring framework"], ["Rails", "rails"], ["HTML", "html|html5"], ["CSS", "css|css3"],
  ["Tailwind", "tailwind|tailwindcss"], ["GraphQL", "graphql"], ["PostgreSQL", "postgres|postgresql"], ["MySQL", "mysql"],
  ["MongoDB", "mongodb"], ["Redis", "redis"], ["AWS", "aws"], ["Azure", "azure"], ["GCP", "gcp|google cloud"], ["Docker", "docker"],
  ["Kubernetes", "kubernetes|k8s"], ["Terraform", "terraform"], ["Linux", "linux"], ["Git", "git|github|gitlab"],
  ["GitHub Actions", "github actions"], ["CI/CD", "ci/cd"], ["Playwright", "playwright"], ["Jira", "jira"], ["Salesforce", "salesforce"],
  ["Apex", "apex"], ["LWC", "lwc|lightning web components?"], ["Machine learning", "machine learning"],
];

// "+" and "#" count as word characters, so "C" never matches inside "C++" and "Java" not inside "JavaScript".
const TECH_PATTERNS = TECH.map(([name, source]) => [name, new RegExp(`(?<![a-z0-9+#])(?:${source})(?![a-z0-9+#])`, "i")] as const);

export function extractTech(text: string): string[] {
  return TECH_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

const NO_SPONSOR: readonly RegExp[] = [
  /\b(?:unable to|not able to|cannot|can't|can not|will not|won't|do not|does not|don't|doesn't|are not|is not)\s+(?:currently\s+)?(?:\w+\s+){0,2}?(?:sponsor\b|(?:offer|provide|support)(?:ing)?\b[^.\n]{0,40}\bsponsorship)/i,
  /\bsponsorship\b[^.\n]{0,40}\b(?:is|are)?\s*(?:not (?:available|offered|provided|possible)|unavailable)/i,
  /\bno\s+(?:visa|immigration|employment|work)\s+sponsorship/i,
  /\bwithout\s+(?:the\s+)?(?:need\s+for\s+)?(?:(?:current|future|now|or|visa|employment|immigration|work|company|employer)[\s,/]+){0,6}sponsorship/i,
];

const ENTRY_LEVEL = /\b(?:new[- ]grad(?:uate)?s?|recent (?:college )?grad(?:uate)?s?|entry[- ]level|early[- ]career)\b/i;

export function extractJobSignals(text: string): JobSignals {
  const caution = cautionsIn(text);
  return {
    ...(caution.length > 0 ? { caution } : {}),
    noSponsorship: NO_SPONSOR.some((re) => re.test(text)),
    entryLevel: ENTRY_LEVEL.test(text),
    tech: extractTech(text),
  };
}
