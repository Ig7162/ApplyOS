/** "Copy my details" (domain/my-details.ts). Owner-scoped, explicit columns (EEO is never read), empty in demo mode. */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getDemoSettings } from "@/db/demo-mode";
import { applications, candidateProfiles } from "@/db/schema";
import { applicationPreferencesSchema, commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { myDetails, type Detail } from "@/domain/my-details";

export interface MyDetails {
  demo: boolean;
  rows: Detail[];
  hasResume: boolean;
  /** The application it was opened from, when it is this user's. */
  job: { company: string; role: string; jobUrl: string } | null;
}

export async function loadMyDetails(db: Db, userId: string, applicationId?: string): Promise<MyDetails> {
  if ((await getDemoSettings(db, userId)).on) return { demo: true, rows: [], hasResume: false, job: null };
  const [[profile], [job]] = await Promise.all([
    db
      .select({ resumeData: candidateProfiles.resumeData, preferences: candidateProfiles.preferences, commonAnswers: candidateProfiles.commonAnswers, key: candidateProfiles.baseResumeKey })
      .from(candidateProfiles)
      .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
      .limit(1),
    applicationId
      ? db.select({ company: applications.company, role: applications.role, jobUrl: applications.jobUrl }).from(applications)
          .where(and(eq(applications.id, applicationId), eq(applications.userId, userId))).limit(1)
      : Promise.resolve([]),
  ]);
  const resume = resumeDataSchema.safeParse(profile?.resumeData);
  const preferences = applicationPreferencesSchema.safeParse(profile?.preferences ?? {});
  const common = commonAnswersSchema.safeParse(profile?.commonAnswers ?? {});
  return {
    demo: false,
    rows: resume.success ? myDetails(resume.data, preferences.success ? preferences.data : {}, common.success ? common.data : commonAnswersSchema.parse({})) : [],
    hasResume: Boolean(profile?.key),
    job: job ?? null,
  };
}
