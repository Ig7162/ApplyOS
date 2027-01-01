/**
 * Greenhouse's repeated "Employment" section, and the question some boards add that points at its "Add another" control.
 * Pure. Everything written comes from the saved work history; a part it does not hold stays blank.
 */
import type { ResumeData } from "@/db/types";

const PARTS = ["company-name", "title", "start-date-month", "start-date-year", "end-date-month", "end-date-year", "current-role"] as const;
export type EmploymentPart = (typeof PARTS)[number];

const FIELD = new RegExp(`^#(${PARTS.join("|")})-(\\d{1,2})(?:_\\d+)?$`);

/** Which box of which entry a selector is; null for anything outside the employment section. */
export function employmentField(selector: string): { part: EmploymentPart; index: number } | null {
  const m = FIELD.exec(selector);
  return m ? { part: m[1] as EmploymentPart, index: Number(m[2]) } : null;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type Job = ResumeData["work"][number];

/** What goes into a box; true = tick it; null = leave it blank. */
export function employmentAnswer(part: EmploymentPart, job: Job): string | true | null {
  if (part === "company-name") return job.company.trim() || null;
  if (part === "title") return job.title.trim() || null;
  // A job with a start date and no end date is the current one.
  if (part === "current-role") return job.startDate && !job.endDate ? true : null;
  const [year, month] = (part.startsWith("start") ? job.startDate : job.endDate)?.split("-") ?? [];
  if (part.endsWith("year")) return year ?? null;
  return (month && MONTHS[Number(month) - 1]) || null;
}

const INSTRUCTION =
  /^please (enter|add|list|include|provide) (all )?(your )?(relevant )?(employment|work experience|work history)( and military service)?( history| information)? above( by)? using the \+ ?add another( employment)?( link| button)?$/;

export function isHistoryAddInstruction(label: string): boolean {
  return INSTRUCTION.test(label.toLowerCase().replace(/[*\u2731]/g, " ").replace(/\s+/g, " ").trim().replace(/[.!]$/, ""));
}

const REFUSES = /\b(no|not|none|n\/?a|decline|never|unable|without)\b/i;

/** The one choice that says "done": a lone option, or Yes of Yes / No. */
export function historyInstructionChoice(options: readonly string[]): string | null {
  const real = options.map((o) => o.trim()).filter((o) => o !== "" && !/^(select\b|choose\b|--)/i.test(o));
  const [only] = real;
  if (real.length === 1 && only && !REFUSES.test(only)) return only;
  const words = real.map((o) => o.toLowerCase());
  if (real.length === 2 && words.includes("yes") && words.includes("no")) return real[words.indexOf("yes")]!;
  return null;
}
