import { and, eq, ne, isNotNull } from "drizzle-orm";
import { companyKey } from "@/domain/company-match";
import { classifyLocation } from "@/domain/job-location";
import type { JobOrigin } from "@/domain/referral-source";
import type { Db } from "./application-transitions";
import { applications, jobMatches, jobPostings, jobSources } from "./schema";

const isList = (ats: string) => ats === "SIMPLIFY" || ats === "THEIRSTACK" || ats === "GITHUB";

/**
 * Where ApplyOS found an application's job: a list (SimplifyJobs, another GitHub list, TheirStack) or the company's own board. An application with no
 * match was pasted as a company link (LinkedIn and Indeed links are resolved to one). Owner-scoped.
 */
export async function getJobOrigin(db: Db, userId: string, applicationId: string): Promise<JobOrigin> {
  const rows = await db
    .select({ ats: jobSources.ats })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .where(and(eq(jobMatches.userId, userId), eq(jobMatches.applicationId, applicationId)));
  return rows.length > 0 && rows.every((r) => isList(r.ats)) ? "job_board" : "company_site";
}

/** getJobOrigin for every application of this user, from one query. */
export async function jobOrigins(db: Db, userId: string): Promise<(applicationId: string) => JobOrigin> {
  const rows = await db
    .select({ applicationId: jobMatches.applicationId, ats: jobSources.ats })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .where(and(eq(jobMatches.userId, userId), isNotNull(jobMatches.applicationId)));
  const onList = new Map<string, boolean>();
  for (const r of rows) if (r.applicationId) onList.set(r.applicationId, (onList.get(r.applicationId) ?? true) && isList(r.ats));
  return (applicationId) => (onList.get(applicationId) ? "job_board" : "company_site");
}

/** Every application of this user with its company's key: the input of getAppliedCompanyKeys for many at once. */
export async function listAppliedCompanies(db: Db, userId: string): Promise<Array<{ id: string; key: string }>> {
  const rows = await db.select({ id: applications.id, company: applications.company }).from(applications).where(eq(applications.userId, userId));
  return rows.map((r) => ({ id: r.id, key: companyKey(r.company) }));
}

/** True only when every stored copy of this application's posting names a place outside the United States. */
export async function getJobOutsideUS(db: Db, userId: string, applicationId: string): Promise<boolean> {
  const rows = await db
    .select({ text: jobPostings.location, country: jobPostings.country, remoteFlag: jobPostings.remote })
    .from(applications)
    .innerJoin(jobPostings, eq(jobPostings.urlNormalized, applications.jobUrlNormalized))
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
  return rows.length > 0 && rows.every((r) => (r.text !== "" || r.country) && classifyLocation(r, { cities: [], states: [] }).tier === "OTHER");
}

/** companyKey()s of every OTHER application of this user, whatever its status. */
export async function getAppliedCompanyKeys(db: Db, userId: string, applicationId: string): Promise<Set<string>> {
  const rows = await db
    .select({ company: applications.company })
    .from(applications)
    .where(and(eq(applications.userId, userId), ne(applications.id, applicationId)));
  return new Set(rows.map((r) => companyKey(r.company)));
}
