/**
 * "Probably a ghost job" and scam warnings for jobs the user sees. Postings are shared public data; anything about an
 * application is looked up by the caller's own ids. Labels only: nothing is hidden or blocked.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, applicationTailoring, jobPostings, jobSources } from "@/db/schema";
import { ghostReason, type RoleCopy } from "@/domain/ghost-job";
import { jobSignalsSchema } from "@/domain/job-signals";
import { cautionLine, cautionsIn, type PostingFlags } from "@/domain/posting-caution";

export type { PostingFlags };

const columns = {
  url: jobPostings.urlNormalized,
  sourceId: jobPostings.sourceId,
  ats: jobSources.ats,
  company: jobPostings.company,
  title: jobPostings.title,
  location: jobPostings.location,
  postedAt: jobPostings.postedAt,
  firstSeenAt: jobPostings.firstSeenAt,
  closedAt: jobPostings.closedAt,
  signals: jobPostings.signals,
};

const role = (p: { sourceId: string; company: string | null; title: string; location: string }) =>
  [p.sourceId, p.company ?? "", p.title, p.location].join("\u0000").toLowerCase();

const listedAt = (p: { postedAt: Date | null; firstSeenAt: Date }) => (p.postedAt && p.postedAt < p.firstSeenAt ? p.postedAt : p.firstSeenAt);

async function read(db: Db, urls: readonly string[], now: Date): Promise<Map<string, { ghost: string | null; codes: string[] }>> {
  const out = new Map<string, { ghost: string | null; codes: string[] }>();
  if (urls.length === 0) return out;
  const select = () => db.select(columns).from(jobPostings).innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId));
  const found = await select().where(inArray(jobPostings.urlNormalized, [...new Set(urls)]));
  if (found.length === 0) return out;
  const all = await select().where(and(inArray(jobPostings.sourceId, [...new Set(found.map((p) => p.sourceId))]), inArray(jobPostings.title, [...new Set(found.map((p) => p.title))])));
  const copies = new Map<string, RoleCopy[]>();
  for (const p of all) {
    // These lists drop roles for age or for not being seen again: a "close" there says nothing about a repost.
    if (p.closedAt && (p.ats === "GITHUB" || p.ats === "THEIRSTACK")) continue;
    copies.set(role(p), [...(copies.get(role(p)) ?? []), { listedAt: listedAt(p), closedAt: p.closedAt }]);
  }
  for (const p of found) {
    const have = out.get(p.url);
    const codes = jobSignalsSchema.safeParse(p.signals).data?.caution ?? [];
    out.set(p.url, { ghost: have?.ghost ?? ghostReason(copies.get(role(p)) ?? [], now), codes: [...(have?.codes ?? []), ...codes] });
  }
  return out;
}

const flags = (ghost: string | null, codes: readonly string[]): PostingFlags | null => {
  const caution = cautionLine(codes);
  return ghost || caution ? { ghost, caution } : null;
};

/** By normalized job URL; a URL with nothing to say is absent. */
export async function flagsByUrl(db: Db, urls: readonly string[], now: Date): Promise<Map<string, PostingFlags>> {
  const out = new Map<string, PostingFlags>();
  for (const [url, r] of await read(db, urls, now)) {
    const f = flags(r.ghost, r.codes);
    if (f) out.set(url, f);
  }
  return out;
}

/** By application id, owner-scoped. The post read when it was filled is checked too. */
export async function flagsForApplications(db: Db, userId: string, ids: readonly string[], now: Date): Promise<Map<string, PostingFlags>> {
  const out = new Map<string, PostingFlags>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({ id: applications.id, url: applications.jobUrlNormalized, text: applicationTailoring.postingText })
    .from(applications)
    .leftJoin(applicationTailoring, and(eq(applicationTailoring.applicationId, applications.id), eq(applicationTailoring.userId, userId)))
    .where(and(eq(applications.userId, userId), inArray(applications.id, [...ids])));
  const byUrl = await read(db, rows.map((r) => r.url), now);
  for (const r of rows) {
    const seen = byUrl.get(r.url);
    const f = flags(seen?.ghost ?? null, [...(seen?.codes ?? []), ...cautionsIn(r.text ?? "")]);
    if (f) out.set(r.id, f);
  }
  return out;
}
