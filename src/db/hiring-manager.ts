/** Owner-scoped read for the hiring-manager finder. Nothing is written. */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getPostingText } from "@/db/ats-mirror";
import { applications, candidateProfiles } from "@/db/schema";
import { getBriefSubject } from "@/db/company-brief";
import { resumeDataSchema, type ResumeData } from "@/db/types";

export interface HiringSubject {
  company: string;
  role: string;
  jobUrl: string;
  listedWebsite: string | null;
  posting: string;
  applied: boolean;
  resume: ResumeData | null;
}

export async function getHiringSubject(db: Db, userId: string, applicationId: string): Promise<HiringSubject | null> {
  const [row] = await db
    .select({ company: applications.company, role: applications.role, jobUrl: applications.jobUrl, status: applications.status, resumeData: candidateProfiles.resumeData })
    .from(applications)
    .innerJoin(candidateProfiles, eq(candidateProfiles.id, applications.candidateProfileId))
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId), eq(candidateProfiles.userId, userId)))
    .limit(1);
  if (!row) return null;
  const brief = await getBriefSubject(db, userId, applicationId);
  return {
    company: row.company,
    role: row.role,
    jobUrl: row.jobUrl,
    listedWebsite: brief?.listedWebsite ?? null,
    posting: brief?.posting ?? (await getPostingText(db, userId, applicationId)) ?? "",
    applied: row.status === "SUBMITTED",
    resume: resumeDataSchema.safeParse(row.resumeData).data ?? null,
  };
}
