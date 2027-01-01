/** "Search anything" over the user's own applications and matched jobs. Owner-scoped, masked in demo mode. */
import { and, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { loadDemo } from "@/db/demo-mode";
import { companySql, freshnessSql } from "@/db/jobs";
import { applications, jobMatches, jobPostings, jobSources } from "@/db/schema";
import { likePattern, type SearchHit } from "@/domain/search";

const EACH = 6;

export async function searchOwn(db: Db, userId: string, q: string): Promise<SearchHit[]> {
  const like = likePattern(q);
  const [apps, jobs, demo] = await Promise.all([
    db
      .select({ id: applications.id, company: applications.company, role: applications.role })
      .from(applications)
      .where(and(eq(applications.userId, userId), or(ilike(applications.company, like), ilike(applications.role, like))))
      .orderBy(desc(applications.createdAt))
      .limit(EACH),
    db
      .select({ id: jobMatches.id, title: jobPostings.title, company: companySql })
      .from(jobMatches)
      .innerJoin(jobPostings, eq(jobPostings.id, jobMatches.postingId))
      .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
      // Queued ones are already listed as applications.
      .where(and(eq(jobMatches.userId, userId), inArray(jobMatches.status, ["NEW", "SAVED"]), isNull(jobPostings.closedAt), or(ilike(jobPostings.title, like), sql`${companySql} ilike ${like}`)))
      .orderBy(sql`${freshnessSql} desc`)
      .limit(EACH),
    loadDemo(db, userId),
  ]);
  // Only the words are masked: a link must stay exactly as it is.
  return [
    ...apps.map((a): SearchHit => ({ group: "Applications", href: `/applications/${a.id}/live`, ...demo.mask({ title: a.role, detail: a.company }) })),
    ...jobs.map((j): SearchHit => ({ group: "Jobs", href: `/jobs?match=${j.id}`, ...demo.mask({ title: j.title, detail: j.company }) })),
  ];
}
