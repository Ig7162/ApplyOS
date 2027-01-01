/** What the user says happened after submitting. Pure rules: stages, their order, dates, and the "speed up" note. */
import { z } from "zod";
import { companyKey } from "./company-match";
import { hasControlChars } from "./outreach-schemas";

export const OUTCOME_STAGES = ["REPLIED", "INTERVIEW", "OFFER", "REJECTED", "WITHDRAWN"] as const;
export type OutcomeStage = (typeof OUTCOME_STAGES)[number];

export const OUTCOME_LABELS: Readonly<Record<OutcomeStage, string>> = {
  REPLIED: "Heard back", INTERVIEW: "Interview", OFFER: "Offer", REJECTED: "Rejected", WITHDRAWN: "Withdrew",
};

export const NOTE_MAX = 200;
const DEADLINE_MAX_DAYS = 365;
const DAY_MS = 24 * 60 * 60_000;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d);
}, "Not a real date");

export const outcomeInput = z.object({
  applicationId: z.string().uuid(),
  stage: z.enum(OUTCOME_STAGES),
  /** When it happened; today if left out. */
  on: day.optional(),
  offerDeadline: day.optional(),
  /** A datetime-local value, in the user's time zone. */
  interviewAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Not a real date and time").optional(),
  note: z.string().trim().max(NOTE_MAX, `Keep the note under ${NOTE_MAX} characters`).refine((v) => !hasControlChars(v, false), "One line only").optional(),
});
export type OutcomeInput = z.infer<typeof outcomeInput>;

/** YYYY-MM-DD in the user's time zone. */
export const localDay = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

const RANK: Partial<Record<OutcomeStage, number>> = { REPLIED: 1, INTERVIEW: 2, OFFER: 3 };
const isClosed = (s: OutcomeStage) => s === "REJECTED" || s === "WITHDRAWN";

/** Why `next` cannot be recorded after `have`, or null. Recording the same stage again edits it. */
export function stageProblem(have: readonly OutcomeStage[], next: OutcomeStage): string | null {
  if (have.includes(next)) return null;
  const closed = have.find(isClosed);
  if (closed) return `This application is marked ${OUTCOME_LABELS[closed]}. Undo that first.`;
  const rank = RANK[next];
  const later = rank === undefined ? undefined : have.find((s) => (RANK[s] ?? 0) > rank);
  return later ? `You already recorded ${OUTCOME_LABELS[later]}. Undo it first if that was a mistake.` : null;
}

/** The stage that describes the application now. */
export function currentStage(have: readonly OutcomeStage[]): OutcomeStage | null {
  return have.find(isClosed) ?? [...have].sort((a, b) => (RANK[b] ?? 0) - (RANK[a] ?? 0))[0] ?? null;
}

export function dateProblem(input: Pick<OutcomeInput, "stage" | "on" | "offerDeadline">, submittedDay: string, today: string): string | null {
  if (input.on && input.on > today) return "That date is in the future.";
  if (input.on && input.on < submittedDay) return "That date is before you submitted.";
  if (!input.offerDeadline) return null;
  if (input.stage !== "OFFER") return "A deadline only goes with an offer.";
  if (input.offerDeadline < today) return "The offer deadline has already passed.";
  return daysBetween(today, input.offerDeadline) > DEADLINE_MAX_DAYS ? "The offer deadline is more than a year away." : null;
}

/* ------------------------------ speed-up note ----------------------------- */

export interface ExpediteInput {
  channel: "EMAIL" | "LINKEDIN";
  recruiterName: string;
  company: string;
  role: string;
  fullName: string;
}

const LINKEDIN_MAX = 300;

/**
 * A polite request to move faster. It says only that there is an offer deadline: it takes nothing about the offer, so it
 * cannot name the other company or give a date or amount. A role title with digits is not quoted.
 */
export function expediteMessage(input: ExpediteInput): { subject: string | null; message: string } {
  const first = input.recruiterName.trim().split(/\s+/)[0] ?? "there";
  const sign = input.fullName.trim();
  const write = (role: string) => {
    const ask = `I applied for ${role} at ${input.company} and remain very interested. I now have an offer with a decision deadline, so I wanted to ask whether your timeline could move a little faster.`;
    return input.channel === "LINKEDIN"
      ? `Hi ${first}, ${ask} Thank you!${sign ? ` ${sign}` : ""}`
      : `Hi ${first},\n\n${ask}\n\nI would be glad to work around your schedule. Thank you for considering it.\n\n${sign}`.trim();
  };
  const named = /\d/.test(input.role) ? "a role" : `the ${input.role} role`;
  let message = write(named);
  if (input.channel === "LINKEDIN" && message.length > LINKEDIN_MAX) message = write("a role");
  if (input.channel === "LINKEDIN" && message.length > LINKEDIN_MAX) message = message.slice(0, LINKEDIN_MAX);
  return { subject: input.channel === "EMAIL" ? "Timeline question about my application" : null, message };
}

/** True if the text names a company the user holds an offer from. */
export function namesOfferCompany(text: string, offerCompanies: readonly string[]): boolean {
  const words = text.normalize("NFKD").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return offerCompanies.some((company) => {
    const key = companyKey(company);
    // Any run of words that spells the company ("Open AI" and "OpenAI").
    return key !== "" && words.some((_, i) => {
      let joined = "";
      for (let j = i; j < words.length && joined.length < key.length; j++) joined += words[j];
      return joined === key;
    });
  });
}
