/** Startup lists: pure parsing and tags. Safe to import from client components. */
import { z } from "zod";
import { boardTokenVariants } from "./job-bridge";

export interface StartupListing {
  readonly slug: string;
  readonly name: string;
  readonly websiteHost: string | null;
  readonly batch: string | null;
  readonly stage: string | null;
  readonly teamSize: number | null;
  readonly industries: string[];
  /** 0 North Carolina, 1 elsewhere in the US or remote, 2 the rest. */
  readonly priority: 0 | 1 | 2;
  readonly launchedAt: Date | null;
}

/** What a job match shows about its company. */
export interface StartupTag {
  readonly source: string;
  readonly batch: string | null;
  readonly stage: string | null;
  readonly teamSize: number | null;
  readonly industries: readonly string[];
  readonly websiteHost: string | null;
}

/** "Startup · W24", or just "Startup". */
export function startupTag(startup: Pick<StartupTag, "batch">): string {
  return startup.batch ? `Startup · ${startup.batch}` : "Startup";
}

/** YC's own short form: "Winter 2024" -> "W24", Spring is "X", Summer "S", Fall "F". */
export function shortBatch(batch: string | null | undefined): string | null {
  const m = /^(winter|spring|summer|fall)\s+20(\d\d)$/i.exec(batch?.trim() ?? "");
  if (!m) return null;
  const season = { winter: "W", spring: "X", summer: "S", fall: "F" }[m[1]!.toLowerCase() as "winter" | "spring" | "summer" | "fall"];
  return `${season}${m[2]}`;
}

const ycCompany = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().regex(/^[a-z0-9][a-z0-9_.-]{0,100}$/i),
  website: z.string().max(500).nullish(),
  all_locations: z.string().max(1000).nullish(),
  team_size: z.number().int().nonnegative().max(10_000_000).nullish(),
  industries: z.array(z.string()).nullish(),
  regions: z.array(z.string()).nullish(),
  batch: z.string().max(40).nullish(),
  stage: z.string().max(40).nullish(),
  status: z.string(),
  isHiring: z.boolean(),
  launched_at: z.number().nullish(),
});

function hostOf(website: string | null | undefined): string | null {
  if (!website) return null;
  try {
    const url = new URL(website);
    return url.protocol === "https:" || url.protocol === "http:" ? url.hostname.replace(/^www\./, "").slice(0, 200) : null;
  } catch {
    return null;
  }
}

function priorityOf(locations: string, regions: readonly string[]): 0 | 1 | 2 {
  if (/, NC\b|North Carolina/.test(locations)) return 0;
  return regions.includes("United States of America") || regions.includes("Remote") || /\bUSA\b/.test(locations) ? 1 : 2;
}

/** The yc-oss company list: active, hiring companies only. Bad rows are skipped; returns null when it is not a list. */
export function parseYcCompanies(body: unknown): StartupListing[] | null {
  if (!Array.isArray(body)) return null;
  const out = new Map<string, StartupListing>();
  for (const raw of body) {
    const c = ycCompany.safeParse(raw);
    if (!c.success || !c.data.isHiring || c.data.status !== "Active") continue;
    const d = c.data;
    const launched = d.launched_at ? new Date(d.launched_at * 1000) : null;
    out.set(d.slug, {
      slug: d.slug,
      name: d.name,
      websiteHost: hostOf(d.website),
      batch: shortBatch(d.batch),
      stage: d.stage || null,
      teamSize: d.team_size ?? null,
      industries: (d.industries ?? []).slice(0, 5).map((i) => i.slice(0, 60)),
      priority: priorityOf(d.all_locations ?? "", d.regions ?? []),
      launchedAt: launched && !Number.isNaN(launched.getTime()) ? launched : null,
    });
  }
  return [...out.values()];
}

export const MAX_STARTUP_TOKENS = 2;

/** Likely board tokens, most likely first: the website's name, the list's slug, then the company name. */
export function startupTokens(company: { name: string; slug: string; websiteHost: string | null }): string[] {
  const labels = company.websiteHost?.split(".") ?? [];
  const domain = labels.length >= 2 ? labels[labels.length - 2]! : "";
  // "acme-2" is the list's way of telling two Acmes apart, not part of the company's name.
  const slug = company.slug.toLowerCase().replace(/-\d+$/, "");
  const all = [domain, ...boardTokenVariants(company.name), slug];
  return [...new Set(all.map((t) => t.toLowerCase()).filter((t) => t.length >= 3 && t.length <= 64))];
}
