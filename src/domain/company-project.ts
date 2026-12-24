/** A company's public context for a plan, and the technology to practise when no gap skill is picked. Pure. */
import { scrubContact } from "./ai-answer";
import type { CompanySection, RoleSection } from "./company-brief";
import { relevantPosting } from "./resume-tailor";
import { sourceText, type SourceResume } from "./resume-facts";
import { findTerm, isCompanyName, isSupported, mentions, termsIn } from "./resume-terms";
import { planCompanySchema, type PlanCompany } from "./skill-plan";

const LINKS = /\b[a-z][a-z0-9+.-]*:\/\/\S+|\bwww\.\S+/gi;
const clean = (s: string) => scrubContact(s.replace(LINKS, " ")).replace(/[<>]/g, " ").replace(/[ \t]+/g, " ").trim().slice(0, 1200);

/** The brief when there is one with content, else the captured posting, else only what the matched posting listed. */
export function companyContext(input: {
  name: string;
  brief?: { company: CompanySection | null; role: RoleSection | null } | null;
  posting?: string | null;
  tech?: readonly string[];
}): PlanCompany {
  const { brief, posting } = input;
  const briefAbout = [brief?.company?.whatTheyBuild, brief?.company?.products.join(", ")].filter(Boolean).join("\n");
  const briefStack = brief?.role?.stack.map((s) => s.name) ?? [];
  const useBrief = briefAbout !== "" || briefStack.length > 0;
  const about = useBrief ? briefAbout : relevantPosting(posting ?? "", 1200);
  const found = useBrief ? briefStack : termsIn(posting ?? "").map((t) => t.name);
  const stack = [...new Set([...found, ...(input.tech ?? [])])].filter((t) => !isCompanyName(t, input.name)).slice(0, 12);
  return planCompanySchema.parse({ name: input.name.trim().slice(0, 120), about: clean(about), stack });
}

/** The company's technologies the user's own data shows, most used first (ties keep the company's order). */
export function rankShownTech(company: PlanCompany, source: SourceResume): string[] {
  const all = sourceText(source);
  const entries = [...source.experience, ...source.projects].map((e) =>
    [...e.technologies, ...e.bullets.flatMap((b) => [b.text, b.impact])].join("\n"),
  );
  return company.stack
    .map((name) => {
      const term = { ...(findTerm(name) ?? { name }), caseSensitive: false };
      return { name, shown: isSupported(term, all), uses: entries.filter((e) => mentions(e, term)).length };
    })
    .filter((t) => t.shown)
    .sort((a, b) => b.uses - a.uses)
    .map((t) => t.name);
}
