/** The user's other resume files and which one goes with a job. Owner-scoped. Never log labels or text. */
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { applications, applicationTailoring, baseResumes, candidateProfiles, jobPostings, users } from "@/db/schema";
import { extractTech, jobSignalsSchema } from "@/domain/job-signals";
import { MAIN_LABEL, MAIN_RESUME, MAX_EXTRA_RESUMES, pickResume, RESUME_LABEL_MAX, type ResumeOption, type ResumePick } from "@/domain/resume-pick";
import { resumeKeyOwner } from "@/lib/storage";

export interface BaseResume {
  id: string;
  label: string;
  fileKey: string;
  tech: string[];
}

export async function listBaseResumes(db: Db, userId: string): Promise<BaseResume[]> {
  return db
    .select({ id: baseResumes.id, label: baseResumes.label, fileKey: baseResumes.fileKey, tech: baseResumes.tech })
    .from(baseResumes)
    .where(eq(baseResumes.userId, userId))
    .orderBy(asc(baseResumes.createdAt), asc(baseResumes.id));
}

const labelSchema = z.string().trim().min(1, "Give the resume a name.").max(RESUME_LABEL_MAX, `Keep the name under ${RESUME_LABEL_MAX} characters.`);

export async function addBaseResume(db: Db, userId: string, input: { label: string; key: string; tech: string[] }): Promise<{ ok: true } | { ok: false; error: string }> {
  const label = labelSchema.safeParse(input.label);
  if (!label.success) return { ok: false, error: label.error.issues[0]?.message ?? "Invalid name." };
  if (resumeKeyOwner(input.key) !== userId) return { ok: false, error: "Invalid file." };
  return db.transaction(async (tx): Promise<{ ok: true } | { ok: false; error: string }> => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    if ((await listBaseResumes(tx, userId)).length >= MAX_EXTRA_RESUMES) return { ok: false, error: `You can add ${MAX_EXTRA_RESUMES} besides the main one.` };
    await tx.insert(baseResumes).values({ userId, label: label.data, fileKey: input.key, tech: input.tech });
    return { ok: true };
  });
}

/** Returns the file key so the caller can delete the file; null if it was not theirs. */
export async function removeBaseResume(db: Db, userId: string, id: string): Promise<string | null> {
  const [row] = await db.delete(baseResumes).where(and(eq(baseResumes.id, id), eq(baseResumes.userId, userId))).returning({ key: baseResumes.fileKey });
  return row?.key ?? null;
}

const mine = (userId: string, id: string) => and(eq(applications.id, id), eq(applications.userId, userId));

/** "main", one of their own resume ids, or null to go back to the automatic pick. */
export async function setResumeChoice(db: Db, userId: string, applicationId: string, choice: string | null): Promise<boolean> {
  if (choice !== null && choice !== MAIN_RESUME && !(await listBaseResumes(db, userId)).some((r) => r.id === choice)) return false;
  const rows = await db.update(applications).set({ resumeChoice: choice }).where(mine(userId, applicationId)).returning({ id: applications.id });
  return rows.length > 0;
}

export interface JobResume {
  pick: ResumePick;
  options: ResumeOption[];
  choice: string | null;
  /** The picked file. */
  key: string;
}

/**
 * Which resume goes with this job, or null when there is only the main one (or the job is not theirs). `readText` gives
 * the main file's text, which is read only when there is something to compare it with.
 */
export async function resumeForJob(db: Db, userId: string, applicationId: string, readText: (key: string) => Promise<string>): Promise<JobResume | null> {
  const extras = (await listBaseResumes(db, userId)).filter((r) => resumeKeyOwner(r.fileKey) === userId);
  if (extras.length === 0) return null;
  const [app] = await db
    .select({ url: applications.jobUrlNormalized, choice: applications.resumeChoice, main: candidateProfiles.baseResumeKey })
    .from(applications)
    .innerJoin(candidateProfiles, and(eq(candidateProfiles.id, applications.candidateProfileId), eq(candidateProfiles.userId, applications.userId)))
    .where(mine(userId, applicationId));
  if (!app?.main) return null;
  const [posting] = await db.select({ signals: jobPostings.signals }).from(jobPostings).where(eq(jobPostings.urlNormalized, app.url)).limit(1);
  let wanted = jobSignalsSchema.safeParse(posting?.signals).data?.tech ?? [];
  if (wanted.length === 0) {
    const [captured] = await db
      .select({ text: applicationTailoring.postingText })
      .from(applicationTailoring)
      .where(and(eq(applicationTailoring.applicationId, applicationId), eq(applicationTailoring.userId, userId)));
    wanted = extractTech(captured?.text ?? "");
  }
  const mainTech = extractTech(await readText(app.main).catch(() => ""));
  const options: ResumeOption[] = [{ id: MAIN_RESUME, label: MAIN_LABEL, tech: mainTech }, ...extras.map((r) => ({ id: r.id, label: r.label, tech: r.tech }))];
  const pick = pickResume(wanted, options, app.choice);
  return { pick, options, choice: app.choice, key: extras.find((r) => r.id === pick.id)?.fileKey ?? app.main };
}
