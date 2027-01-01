/**
 * How many applications ApplyOS may start at one company on its own: auto-queue, first-hour, overnight matches and a
 * batch queued from the Jobs list. The user's own single Queue or pasted link is never refused. Pure.
 */
import { z } from "zod";
import { companyKey } from "@/domain/company-match";

export const DEFAULT_COMPANY_CAP = 3;
export const COMPANY_CAP_DAYS = 30;
export const companyCapSchema = z.coerce.number().int().min(1).max(20);

export const companyCapSince = (now: Date): Date => new Date(now.getTime() - COMPANY_CAP_DAYS * 24 * 60 * 60_000);

/** Counts by company; `take` says whether one more may be started and, when it may, counts it. */
export function companyAllowance(recent: readonly string[], cap: number): { take: (company: string) => boolean; add: (company: string) => void } {
  const counts = new Map<string, number>();
  const add = (company: string) => {
    const key = companyKey(company);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  recent.forEach(add);
  return { take: (company) => (counts.get(companyKey(company)) ?? 0) < cap, add };
}

export const companyCapMessage = (n: number, cap: number): string =>
  `${n} left out: already ${cap} ${cap === 1 ? "application" : "applications"} at that company in ${COMPANY_CAP_DAYS} days. Queue one yourself to add more.`;

export interface CompanyApplication {
  id: string;
  company: string;
  createdAt: Date;
  submittedAt: Date | null;
  /** Discarded by the user and never sent. */
  discarded: boolean;
}

/** "You applied here before · 3 days ago", from the user's other applications at that company; null when none. */
export function appliedBefore(
  mine: readonly CompanyApplication[],
  company: string,
  ownUrlApplicationId: string | null,
  ago: (at: Date) => string,
): string | null {
  const key = companyKey(company);
  const there = mine.filter((a) => a.id !== ownUrlApplicationId && companyKey(a.company) === key && (a.submittedAt !== null || !a.discarded));
  const latest = (dates: readonly Date[]) => new Date(Math.max(...dates.map((d) => d.getTime())));
  const sent = there.flatMap((a) => (a.submittedAt ? [a.submittedAt] : []));
  if (sent.length > 0) return `You applied here before · ${ago(latest(sent))}`;
  return there.length > 0 ? `You have another application here · started ${ago(latest(there.map((a) => a.createdAt)))}` : null;
}
