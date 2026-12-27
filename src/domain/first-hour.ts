/** First-hour mode: which new matches are started right away. Pure. */
import { z } from "zod";
import { isBlockedSite } from "@/domain/job-posting";
import type { Freshness } from "@/domain/freshness";

export const FIRST_HOUR_WINDOW_MS = 60 * 60_000;

export const firstHourSettingsSchema = z.object({
  enabled: z.boolean(),
  minFit: z.coerce.number().int().min(60).max(100),
  maxPerDay: z.coerce.number().int().min(1).max(20),
});
export type FirstHourSettings = z.infer<typeof firstHourSettingsSchema>;
export const FIRST_HOUR_DEFAULTS: Readonly<FirstHourSettings> = { enabled: false, minFit: 85, maxPerDay: 5 };

/**
 * True only when the saved work authorization text plainly says US citizen. Anything else, including a bare "citizen",
 * another country's citizenship or a negation, counts as unknown.
 */
export function saysUsCitizen(workAuthorization: string | undefined): boolean {
  const t = (workAuthorization ?? "").toLowerCase().replace(/\./g, "").replace(/[^a-z]+/g, " ").trim();
  if (/\b(not|non|no|pending|future|eligible|applying|spouse|married)\b/.test(t)) return false;
  return /\b(us|usa|united states|american) citizen(ship)?\b|\bcitizen of (the )?(us|usa|united states)\b/.test(t);
}

export interface FirstHourCandidate {
  status: "NEW" | "SAVED" | "DISMISSED" | "QUEUED";
  url: string;
  fit: number;
  freshness: Freshness;
  closed: boolean;
  noSponsorship: boolean;
  usCitizenOnly: boolean;
}

export interface FirstHourUser {
  needsSponsorship: boolean;
  usCitizen: boolean;
}

export type FirstHourSkip = "not_new" | "closed" | "blocked_site" | "below_fit" | "not_fresh" | "no_sponsorship" | "citizens_only";

/** Null = eligible. */
export function firstHourSkip(c: FirstHourCandidate, settings: Pick<FirstHourSettings, "minFit">, user: FirstHourUser, now: Date): FirstHourSkip | null {
  if (c.status !== "NEW") return "not_new";
  if (c.closed) return "closed";
  if (!URL.canParse(c.url) || isBlockedSite(new URL(c.url).hostname)) return "blocked_site";
  if (c.fit < settings.minFit) return "below_fit";
  // Without the board's own date, "new" only means new to ApplyOS (a company just added to the watchlist).
  if (!c.freshness.fromAts || now.getTime() - c.freshness.at.getTime() > FIRST_HOUR_WINDOW_MS) return "not_fresh";
  if (c.noSponsorship && user.needsSponsorship) return "no_sponsorship";
  if (c.usCitizenOnly && !user.usCitizen) return "citizens_only";
  return null;
}
