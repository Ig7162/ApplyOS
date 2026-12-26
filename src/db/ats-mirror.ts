/** Owner-scoped reads for the ATS mirror. Nothing is written. Posting text and file keys are never logged. */
import { and, desc, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, applicationTailoring, candidateProfiles, tailoredResumes } from "@/db/schema";

export const BASE_SOURCE = "base";

export interface ResumeSource {
  /** "base" for the default profile's upload, else the tailored resume's id. */
  id: string;
  label: string;
  fileKey: string;
}

export async function listResumeSources(db: Db, userId: string): Promise<ResumeSource[]> {
  const [profile] = await db
    .select({ key: candidateProfiles.baseResumeKey })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  const tailored = await db
    .select({ id: tailoredResumes.id, fileKey: tailoredResumes.fileKey, company: applications.company, role: applications.role })
    .from(tailoredResumes)
    .innerJoin(applications, and(eq(applications.id, tailoredResumes.applicationId), eq(applications.userId, userId)))
    .where(and(eq(tailoredResumes.userId, userId), eq(tailoredResumes.status, "APPROVED")))
    .orderBy(desc(tailoredResumes.updatedAt))
    .limit(50);
  return [
    ...(profile?.key ? [{ id: BASE_SOURCE, label: "Your uploaded resume", fileKey: profile.key }] : []),
    ...tailored.map((t) => ({ id: t.id, label: `Tailored: ${t.company}, ${t.role}`, fileKey: t.fileKey })),
  ];
}

export interface PostingChoice {
  applicationId: string;
  label: string;
}

/** Applications that have captured job posting text to check keywords against. */
export async function listPostingChoices(db: Db, userId: string): Promise<PostingChoice[]> {
  const rows = await db
    .select({ applicationId: applications.id, company: applications.company, role: applications.role })
    .from(applicationTailoring)
    .innerJoin(applications, and(eq(applications.id, applicationTailoring.applicationId), eq(applications.userId, userId)))
    .where(and(eq(applicationTailoring.userId, userId), isNotNull(applicationTailoring.postingText)))
    .orderBy(desc(applicationTailoring.updatedAt))
    .limit(50);
  return rows.map((r) => ({ applicationId: r.applicationId, label: `${r.company}, ${r.role}` }));
}

export async function getPostingText(db: Db, userId: string, applicationId: string): Promise<string | null> {
  const [row] = await db
    .select({ text: applicationTailoring.postingText })
    .from(applicationTailoring)
    .innerJoin(applications, and(eq(applications.id, applicationTailoring.applicationId), eq(applications.userId, userId)))
    .where(and(eq(applicationTailoring.applicationId, applicationId), eq(applicationTailoring.userId, userId)))
    .limit(1);
  return row?.text ?? null;
}
