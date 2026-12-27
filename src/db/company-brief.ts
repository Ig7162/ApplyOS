/** Owner-scoped reads for the company brief. Nothing is written. */
import { and, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getPostingText } from "@/db/ats-mirror";
import { applications, jobPostings, startupCompanies } from "@/db/schema";
import { getTailorSubject, type TailorSubject } from "@/db/tailored-resumes";

export interface BriefSubject extends TailorSubject {
  /** Captured posting text, "" when none. */
  posting: string;
  /** Website a public startup list gives for the board this job link came from. */
  listedWebsite: string | null;
}

export async function getBriefSubject(db: Db, userId: string, applicationId: string): Promise<BriefSubject | null> {
  const subject = await getTailorSubject(db, userId, applicationId);
  if (!subject) return null;
  const [listed] = await db
    .select({ host: startupCompanies.websiteHost })
    .from(applications)
    .innerJoin(jobPostings, eq(jobPostings.urlNormalized, applications.jobUrlNormalized))
    .innerJoin(startupCompanies, eq(startupCompanies.sourceId, jobPostings.sourceId))
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), isNotNull(startupCompanies.websiteHost)))
    .limit(1);
  return { ...subject, posting: (await getPostingText(db, userId, applicationId)) ?? "", listedWebsite: listed?.host ?? null };
}
