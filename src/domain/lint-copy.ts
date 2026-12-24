/** Lint findings in plain language. Pure. */
import type { LintIssue } from "./resume-lint";

const COPY: Record<LintIssue["code"], { label: string; why: string }> = {
  weak_verb: { label: "Weak opening", why: "Bullets read stronger when they start with what you did: Built, Reduced, Automated." },
  missing_tech: { label: "No tech named", why: "Recruiters and resume filters look for the tools you used." },
  missing_metric: { label: "No number", why: "A measured result is more convincing. Add one under Facts for tailored resumes on your profile." },
  unsupported_number: { label: "Number not in your data", why: "Every number has to come from this bullet or its recorded impact." },
  unsupported_tech: { label: "Not in your data", why: "A bullet can name a technology only if its own text, impact or project lists it." },
  dropped_number: { label: "Number dropped", why: "Keep the numbers your own bullet has. Choose Original to restore them." },
  placeholder: { label: "Placeholder left in", why: "It would be printed exactly as written, so it cannot be kept. Replace it or remove the bullet." },
  filler_wording: { label: "Filler wording", why: "Say what you did and what it changed, without \"accomplishing\"." },
  too_long: { label: "Too long", why: "Aim for one page, about 550 to 650 words." },
  too_many_bullets: { label: "Too many bullets", why: "Keep the most relevant five." },
};

export interface Chip {
  severity: LintIssue["severity"];
  label: string;
  detail: string;
}

export function lintChip(issue: LintIssue): Chip {
  if (issue.confirmed) return { severity: "warning", label: "Your claim (confirmed)", detail: `${issue.message}. You confirmed you can back it up.` };
  const { label, why } = COPY[issue.code];
  // Claim and length findings carry the specific word or count in their own message.
  const specific = ["unsupported_number", "unsupported_tech", "dropped_number", "too_long"].includes(issue.code);
  return { severity: issue.severity, label, detail: specific ? `${issue.message}. ${why}` : why };
}
