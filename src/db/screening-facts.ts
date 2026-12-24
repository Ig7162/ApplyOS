import { and, eq, ne } from "drizzle-orm";
import { companyKey } from "@/domain/company-match";
import type { JobOrigin } from "@/domain/referral-source";
import type { Db } from "./application-transitions";
import { applications, jobMatches, jobPostings, jobSources } from "./schema";

/**
 * Where ApplyOS found an application's job: a list (SimplifyJobs) or the company's own board. An application with no
 * match was pasted as a company link (LinkedIn and Indeed links are resolved to one). Owner-scoped.
 */
export async function getJobOrigin(db: Db, userId: string, applicationId: string): Promise<JobOrigin> {
  const rows = await db
    .select({ ats: jobSources.ats })
    .from(jobMatches)
    .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
    .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
    .where(and(eq(jobMatches.userId, userId), eq(jobMatches.applicationId, applicationId)));
  return rows.length > 0 && rows.every((r) => r.ats === "SIMPLIFY") ? "job_board" : "company_site";
}

/** companyKey()s of every OTHER application of this user, whatever its status. */
export async function getAppliedCompanyKeys(db: Db, userId: string, applicationId: string): Promise<Set<string>> {
  const rows = await db
    .select({ company: applications.company })
    .from(applications)
    .where(and(eq(applications.userId, userId), ne(applications.id, applicationId)));
  return new Set(rows.map((r) => companyKey(r.company)));
}
