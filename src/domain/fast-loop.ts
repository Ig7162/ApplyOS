/**
 * "Fast-loop targeting": which companies tend to answer quickly. Built only from the user's own recorded outcomes, with
 * one weak, labelled guess (a small team) where there is no history. No outside company data. Pure.
 */
import { companyKey } from "./company-match";
import { median } from "./analytics";
import type { OutcomeStage } from "./outcomes";

const DAY_MS = 24 * 60 * 60_000;
const FAST_OFFER_DAYS = 30;
const SLOW_OFFER_DAYS = 60;
const FAST_REPLY_DAYS = 7;
const SLOW_REPLY_DAYS = 21;
export const SMALL_TEAM_MAX = 50;
/** A rejection is not a reply here: a company that says no quickly is not one that hires quickly. */
const REPLY_STAGES: ReadonlySet<OutcomeStage> = new Set(["REPLIED", "INTERVIEW", "OFFER"]);

export type Speed = "fast" | "typical" | "slow" | "unknown";
export type SpeedBasis = "your history" | "small team" | "none";

export interface SpeedEstimate {
  speed: Speed;
  medianDaysToReply?: number;
  medianDaysToOffer?: number;
  basis: SpeedBasis;
}

export interface OutcomeSample {
  applicationId: string;
  company: string;
  submittedAt: Date;
  stage: OutcomeStage;
  at: Date;
}

export interface CompanyHistory {
  medianDaysToReply?: number;
  medianDaysToOffer?: number;
}

/** What a startup list says about a company. Its presence means it is on one. */
export interface StartupPrior {
  teamSize: number | null;
}

/** By companyKey: median days from submitting to the first reply, and to an offer. */
export function companyHistories(samples: readonly OutcomeSample[]): Map<string, CompanyHistory> {
  const perApp = new Map<string, { key: string; reply?: number; offer?: number }>();
  for (const s of samples) {
    const key = companyKey(s.company);
    if (!key || !REPLY_STAGES.has(s.stage)) continue;
    const days = Math.max(0, (s.at.getTime() - s.submittedAt.getTime()) / DAY_MS);
    const entry = perApp.get(s.applicationId) ?? { key };
    entry.reply = Math.min(entry.reply ?? Infinity, days);
    if (s.stage === "OFFER") entry.offer = days;
    perApp.set(s.applicationId, entry);
  }
  const lists = new Map<string, { reply: number[]; offer: number[] }>();
  for (const e of perApp.values()) {
    const list = lists.get(e.key) ?? { reply: [], offer: [] };
    if (e.reply !== undefined) list.reply.push(e.reply);
    if (e.offer !== undefined) list.offer.push(e.offer);
    lists.set(e.key, list);
  }
  const round = (n: number) => Math.round(n * 10) / 10;
  return new Map([...lists].map(([key, l]) => {
    const reply = median(l.reply);
    const offer = median(l.offer);
    return [key, { ...(reply === null ? {} : { medianDaysToReply: round(reply) }), ...(offer === null ? {} : { medianDaysToOffer: round(offer) }) }];
  }));
}

const grade = (days: number, fast: number, slow: number): Speed => (days <= fast ? "fast" : days > slow ? "slow" : "typical");

export function estimateSpeed(history: CompanyHistory | undefined, startup: StartupPrior | null | undefined): SpeedEstimate {
  // Time to an offer says more than time to a first reply.
  if (history?.medianDaysToOffer !== undefined) {
    return { ...history, speed: grade(history.medianDaysToOffer, FAST_OFFER_DAYS, SLOW_OFFER_DAYS), basis: "your history" };
  }
  if (history?.medianDaysToReply !== undefined) {
    return { ...history, speed: grade(history.medianDaysToReply, FAST_REPLY_DAYS, SLOW_REPLY_DAYS), basis: "your history" };
  }
  if (startup && (startup.teamSize === null || startup.teamSize <= SMALL_TEAM_MAX)) return { speed: "fast", basis: "small team" };
  return { speed: "unknown", basis: "none" };
}

/** The tag for a company that moves fast, or null. The guess is worded as one. */
export function movesFastTag(e: SpeedEstimate): { label: string; title: string } | null {
  if (e.speed !== "fast") return null;
  if (e.basis === "small team") {
    return { label: "Moves fast · small team", title: "A guess: small teams are usually faster. You have no history with this company." };
  }
  const days = e.medianDaysToOffer !== undefined ? `an offer in about ${e.medianDaysToOffer}` : `a reply in about ${e.medianDaysToReply}`;
  return { label: "Moves fast · your history", title: `From your own applications: ${days} days` };
}
