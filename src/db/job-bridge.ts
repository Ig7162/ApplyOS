/** Company lookup for the LinkedIn/Indeed bridge. Reads only the shared job lists (no user data). */
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { jobPostings, jobSources } from "@/db/schema";
import { companyKey } from "@/domain/job-bridge";
import { isBlockedSite } from "@/domain/job-posting";
import { parseWorkdaySlug } from "@/domain/job-sources";
import type { KnownCompany } from "@/lib/job-bridge-resolver";

export async function findKnownCompany(db: Db, company: string): Promise<KnownCompany> {
  const key = companyKey(company);
  const none: KnownCompany = { sources: [], postings: [] };
  if (!key) return none;
  const all = await db.select({ id: jobSources.id, ats: jobSources.ats, slug: jobSources.slug, label: jobSources.label }).from(jobSources);
  const sources = all.filter((s) => {
    const slug = s.ats === "WORKDAY" ? (parseWorkdaySlug(s.slug)?.tenant ?? "") : s.slug;
    return companyKey(s.label) === key || companyKey(slug) === key;
  });
  if (sources.length === 0) return none;
  const rows = await db
    .select({ title: jobPostings.title, location: jobPostings.location, url: jobPostings.url, ats: jobSources.ats })
    .from(jobPostings)
    .innerJoin(jobSources, eq(jobPostings.sourceId, jobSources.id))
    .where(and(inArray(jobPostings.sourceId, sources.map((s) => s.id)), isNull(jobPostings.closedAt)))
    .limit(5000);
  return {
    sources: sources.map((s) => ({ ats: s.ats, slug: s.slug })),
    postings: rows.filter((r) => !isBlockedSite(new URL(r.url).hostname)),
  };
}
