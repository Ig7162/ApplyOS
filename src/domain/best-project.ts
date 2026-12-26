/**
 * Which of the user's own projects speaks best to one posting. Pure, no model. Only the project's own words count.
 * Inputs are personal data: never log them.
 */
import type { SourceResume } from "./resume-facts";
import { containsWord, isCompanyName, isSupported, termsIn } from "./resume-terms";

export interface BestProject {
  name: string;
  /** Posting technologies the project's own data shows. */
  tech: string[];
  /** Words of the job title the project uses. */
  roleWords: string[];
}

const GENERIC = new Set(
  "software engineer engineering developer development senior junior staff lead principal associate intern internship new grad graduate entry level the and for with of ii iii remote".split(" "),
);

export function bestProject(source: SourceResume, posting: string, title: string | null, company: string): BestProject | null {
  const terms = termsIn(posting).filter((t) => !isCompanyName(t.name, company));
  const words = [...new Set((title ?? "").toLowerCase().match(/[a-z][a-z-]+/g) ?? [])].filter(
    (w) => w.length > 2 && !GENERIC.has(w) && !isCompanyName(w, company),
  );
  const ranked = source.projects
    .map((p) => {
      const text = [p.name, ...p.technologies, ...p.bullets.flatMap((b) => [b.text, b.impact])].join("\n");
      return { name: p.name, tech: terms.filter((t) => isSupported(t, text)).map((t) => t.name), roleWords: words.filter((w) => containsWord(text, w)) };
    })
    .filter((p) => p.tech.length + p.roleWords.length > 0)
    // Technologies outrank role words; ties keep the profile's order.
    .sort((a, b) => b.tech.length - a.tech.length || b.roleWords.length - a.roleWords.length);
  return ranked[0] ?? null;
}

export const projectReason = (p: BestProject): string =>
  [p.tech.length ? `uses ${p.tech.slice(0, 5).join(", ")} from the posting` : "", p.roleWords.length ? `matches "${p.roleWords.join('", "')}" in the title` : ""]
    .filter(Boolean)
    .join(" and ");
