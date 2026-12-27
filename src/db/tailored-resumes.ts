/** All tailored-resume storage. Every query is scoped by userId. Content holds personal data: never log it. */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications, applicationTailoring, candidateProfiles, resumeFacts, tailoredResumes, userSettings } from "@/db/schema";
import { resumeDataSchema } from "@/db/types";
import { buildSourceResume, EMPTY_RESUME_FACTS, resumeFactsSchema, type ResumeFacts, type SourceResume } from "@/domain/resume-facts";
import { needsReading } from "@/domain/auto-use-gate";
import { lintReportSchema, type LintReport } from "@/domain/resume-lint";
import { fallbackReason } from "@/domain/tailored-card-state";
import { tailoredResumeSchema, type TailoredResume } from "@/domain/resume-tailor";

export async function isTailoringEnabled(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.select({ on: userSettings.tailorResume }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row?.on ?? false;
}

export async function setTailoringEnabled(db: Db, userId: string, on: boolean): Promise<void> {
  // Switching tailoring off also switches automatic use off, so it cannot come back by itself later.
  const patch = { tailorResume: on, ...(on ? {} : { tailorAutoUse: false }) };
  await db
    .insert(userSettings)
    .values({ userId, ...patch })
    .onConflictDoUpdate({ target: userSettings.userId, set: { ...patch, updatedAt: new Date() } });
}

/** "Tailor and use automatically": only ever true while tailoring itself is on. */
export async function isTailorAutoUse(db: Db, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ on: userSettings.tailorResume, auto: userSettings.tailorAutoUse })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return (row?.on && row.auto) ?? false;
}

export async function saveTailorSettings(db: Db, userId: string, input: { tailorResume: boolean; autoUse: boolean }): Promise<void> {
  const patch = { tailorResume: input.tailorResume, tailorAutoUse: input.tailorResume && input.autoUse };
  await db
    .insert(userSettings)
    .values({ userId, ...patch })
    .onConflictDoUpdate({ target: userSettings.userId, set: { ...patch, updatedAt: new Date() } });
}

/** The default profile's resume and facts, for the profile page. */
export async function getProfileFacts(db: Db, userId: string): Promise<{ profileId: string; facts: ResumeFacts; source: SourceResume; work: ReturnType<typeof resumeDataSchema.parse>["work"] } | null> {
  const [row] = await db
    .select({ id: candidateProfiles.id, resumeData: candidateProfiles.resumeData, facts: resumeFacts.data })
    .from(candidateProfiles)
    .leftJoin(resumeFacts, and(eq(resumeFacts.candidateProfileId, candidateProfiles.id), eq(resumeFacts.userId, userId)))
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  if (!row) return null;
  const resume = resumeDataSchema.parse(row.resumeData);
  const facts = resumeFactsSchema.parse(row.facts ?? EMPTY_RESUME_FACTS);
  return { profileId: row.id, facts, source: buildSourceResume(resume, facts), work: resume.work };
}

/** One profile's facts for tailored resumes; empty when there are none or they cannot be read. */
export async function getResumeFacts(db: Db, userId: string, profileId: string): Promise<ResumeFacts> {
  const [row] = await db
    .select({ data: resumeFacts.data })
    .from(resumeFacts)
    .where(and(eq(resumeFacts.candidateProfileId, profileId), eq(resumeFacts.userId, userId)))
    .limit(1);
  const facts = resumeFactsSchema.safeParse(row?.data ?? EMPTY_RESUME_FACTS);
  return facts.success ? facts.data : EMPTY_RESUME_FACTS;
}

export async function saveResumeFacts(db: Db, userId: string, facts: ResumeFacts): Promise<boolean> {
  const data = resumeFactsSchema.parse(facts);
  const [profile] = await db
    .select({ id: candidateProfiles.id })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  if (!profile) return false;
  await db
    .insert(resumeFacts)
    .values({ candidateProfileId: profile.id, userId, data })
    .onConflictDoUpdate({ target: resumeFacts.candidateProfileId, set: { data, updatedAt: new Date() }, setWhere: eq(resumeFacts.userId, userId) });
  return true;
}

export interface TailorSubject {
  source: SourceResume;
  company: string;
  role: string;
  jobUrl: string;
}

/** The application and the resume of the profile it uses, both owned by `userId`. */
export async function getTailorSubject(db: Db, userId: string, applicationId: string): Promise<TailorSubject | null> {
  const [row] = await db
    .select({ company: applications.company, role: applications.role, jobUrl: applications.jobUrl, resumeData: candidateProfiles.resumeData, facts: resumeFacts.data })
    .from(applications)
    .innerJoin(candidateProfiles, and(eq(candidateProfiles.id, applications.candidateProfileId), eq(candidateProfiles.userId, userId)))
    .leftJoin(resumeFacts, and(eq(resumeFacts.candidateProfileId, candidateProfiles.id), eq(resumeFacts.userId, userId)))
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!row) return null;
  const resume = resumeDataSchema.safeParse(row.resumeData);
  if (!resume.success) return null;
  const facts = resumeFactsSchema.safeParse(row.facts ?? EMPTY_RESUME_FACTS);
  return { source: buildSourceResume(resume.data, facts.success ? facts.data : EMPTY_RESUME_FACTS), company: row.company, role: row.role, jobUrl: row.jobUrl };
}

export interface TailoringState {
  postingText: string | null;
  generation: string | null;
  resumeUsed: string | null;
  updatedAt: Date;
}

export async function getTailoringState(db: Db, userId: string, applicationId: string): Promise<TailoringState | null> {
  const [row] = await db
    .select({ postingText: applicationTailoring.postingText, generation: applicationTailoring.generation, resumeUsed: applicationTailoring.resumeUsed, updatedAt: applicationTailoring.updatedAt })
    .from(applicationTailoring)
    .where(and(eq(applicationTailoring.applicationId, applicationId), eq(applicationTailoring.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** False when the application is not this user's. */
export async function setTailoringState(db: Db, userId: string, applicationId: string, patch: Partial<Omit<TailoringState, "updatedAt">>): Promise<boolean> {
  const [owned] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!owned) return false;
  await db
    .insert(applicationTailoring)
    .values({ applicationId, userId, ...patch })
    .onConflictDoUpdate({
      target: applicationTailoring.applicationId,
      set: { ...patch, updatedAt: new Date() },
      setWhere: eq(applicationTailoring.userId, userId),
    });
  return true;
}

/** An audit note on a run that is waiting for the user; the status does not change. No-op for someone else's application. */
export async function recordResumeSwapEvent(db: Db, userId: string, applicationId: string, message: string): Promise<void> {
  const [owned] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!owned) return;
  await db.insert(applicationEvents).values({ applicationId, fromStatus: "AWAITING_HUMAN", toStatus: "AWAITING_HUMAN", actor: "WORKER", message });
}

export interface TailoredRow {
  id: string;
  status: "DRAFT" | "APPROVED" | "REJECTED";
  content: TailoredResume;
  lint: LintReport;
  fileKey: string;
  autoApproved: boolean;
  updatedAt: Date;
}

const columns = {
  id: tailoredResumes.id,
  status: tailoredResumes.status,
  content: tailoredResumes.content,
  lint: tailoredResumes.lint,
  fileKey: tailoredResumes.fileKey,
  autoApproved: tailoredResumes.autoApproved,
  updatedAt: tailoredResumes.updatedAt,
};
const parseRow = (row: TailoredRow): TailoredRow => ({ ...row, content: tailoredResumeSchema.parse(row.content), lint: lintReportSchema.parse(row.lint) });
const owned = (userId: string, applicationId: string) => and(eq(tailoredResumes.userId, userId), eq(tailoredResumes.applicationId, applicationId));

export async function getLatestTailored(db: Db, userId: string, applicationId: string): Promise<TailoredRow | null> {
  const [row] = await db.select(columns).from(tailoredResumes).where(owned(userId, applicationId)).orderBy(desc(tailoredResumes.createdAt)).limit(1);
  return row ? parseRow(row) : null;
}

export async function getApprovedFileKey(db: Db, userId: string, applicationId: string): Promise<string | null> {
  const [row] = await db
    .select({ fileKey: tailoredResumes.fileKey })
    .from(tailoredResumes)
    .where(and(owned(userId, applicationId), eq(tailoredResumes.status, "APPROVED")))
    .limit(1);
  return row?.fileKey ?? null;
}

/** Whether the approved resume a run is about to upload is one the user must read first. True when it cannot be told. */
export async function approvedNeedsReading(db: Db, userId: string, applicationId: string): Promise<boolean> {
  const [row] = await db.select(columns).from(tailoredResumes).where(and(owned(userId, applicationId), eq(tailoredResumes.status, "APPROVED"))).limit(1);
  return row ? needsReading(parseRow(row)) : true;
}

/** A new draft replaces earlier drafts and rejections (an approved one stays in use). Returns their file keys. */
export async function insertDraft(
  db: Db,
  input: { userId: string; applicationId: string; content: TailoredResume; lint: LintReport; fileKey: string },
): Promise<{ id: string; staleKeys: string[] }> {
  const content = tailoredResumeSchema.parse(input.content);
  const lint = lintReportSchema.parse(input.lint);
  return db.transaction(async (tx) => {
    const stale = await tx
      .delete(tailoredResumes)
      .where(and(owned(input.userId, input.applicationId), inArray(tailoredResumes.status, ["DRAFT", "REJECTED"])))
      .returning({ fileKey: tailoredResumes.fileKey });
    const [row] = await tx
      .insert(tailoredResumes)
      .values({ userId: input.userId, applicationId: input.applicationId, content, lint, fileKey: input.fileKey })
      .returning({ id: tailoredResumes.id });
    return { id: row.id, staleKeys: stale.map((s) => s.fileKey) };
  });
}

/** Saves edited content as DRAFT or APPROVED; approving retires any other approved version. */
export async function updateTailored(
  db: Db,
  input: { userId: string; applicationId: string; id: string; content: TailoredResume; lint: LintReport; fileKey: string; status: "DRAFT" | "APPROVED" },
): Promise<boolean> {
  const content = tailoredResumeSchema.parse(input.content);
  const lint = lintReportSchema.parse(input.lint);
  return db.transaction(async (tx) => {
    const mine = and(owned(input.userId, input.applicationId), eq(tailoredResumes.id, input.id));
    const [row] = await tx.select({ id: tailoredResumes.id }).from(tailoredResumes).where(mine).for("update");
    if (!row) return false;
    if (input.status === "APPROVED") {
      await tx
        .update(tailoredResumes)
        .set({ status: "REJECTED", updatedAt: new Date() })
        .where(and(owned(input.userId, input.applicationId), eq(tailoredResumes.status, "APPROVED")));
    }
    await tx.update(tailoredResumes).set({ content, lint, fileKey: input.fileKey, status: input.status, autoApproved: false, updatedAt: new Date() }).where(mine);
    return true;
  });
}

/** "Use original": nothing tailored will be uploaded for this application. */
export async function rejectTailored(db: Db, userId: string, applicationId: string): Promise<void> {
  await db.update(tailoredResumes).set({ status: "REJECTED", updatedAt: new Date() }).where(owned(userId, applicationId));
}

/** One tailored resume by its own id; null when it does not exist or is not this user's. */
export async function getTailoredById(db: Db, userId: string, id: string): Promise<(TailoredRow & { applicationId: string }) | null> {
  const [row] = await db
    .select({ ...columns, applicationId: tailoredResumes.applicationId })
    .from(tailoredResumes)
    .where(and(eq(tailoredResumes.id, id), eq(tailoredResumes.userId, userId)))
    .limit(1);
  return row ? { ...parseRow(row), applicationId: row.applicationId } : null;
}

/** Drafts and approved versions across applications, newest first, for the profile page. No resume content. */
export async function listTailored(db: Db, userId: string, limit = 20) {
  return db
    .select({
      id: tailoredResumes.id,
      applicationId: tailoredResumes.applicationId,
      status: tailoredResumes.status,
      autoApproved: tailoredResumes.autoApproved,
      updatedAt: tailoredResumes.updatedAt,
      company: applications.company,
      role: applications.role,
    })
    .from(tailoredResumes)
    .innerJoin(applications, and(eq(applications.id, tailoredResumes.applicationId), eq(applications.userId, userId)))
    .where(and(eq(tailoredResumes.userId, userId), inArray(tailoredResumes.status, ["DRAFT", "APPROVED"])))
    .orderBy(desc(tailoredResumes.updatedAt))
    .limit(limit);
}

export async function getApprovedTailoredId(db: Db, userId: string, applicationId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: tailoredResumes.id })
    .from(tailoredResumes)
    .where(and(owned(userId, applicationId), eq(tailoredResumes.status, "APPROVED")))
    .limit(1);
  return row?.id ?? null;
}

/** A draft nobody has saved, edited or rejected since a run or the worker wrote it: every later write moves `updatedAt`. */
const machineWritten = sql<boolean>`${tailoredResumes.updatedAt} = ${tailoredResumes.createdAt}`;

export async function isUntouchedDraft(db: Db, userId: string, applicationId: string, id: string): Promise<boolean> {
  const [row] = await db
    .select({ status: tailoredResumes.status, untouched: machineWritten })
    .from(tailoredResumes)
    .where(and(owned(userId, applicationId), eq(tailoredResumes.id, id)))
    .limit(1);
  return row?.status === "DRAFT" && row.untouched;
}

/**
 * Approves a machine-written draft under "Tailor and use automatically", storing the checked (perhaps repaired) version.
 * A compare-and-swap: refused (false) when the setting is off, the draft was touched or is gone, or another version is
 * already approved. So an edit or "Use original" made meanwhile wins.
 */
export async function autoApproveTailored(
  db: Db,
  userId: string,
  applicationId: string,
  id: string,
  checked: { content: TailoredResume; lint: LintReport; fileKey: string },
): Promise<boolean> {
  const content = tailoredResumeSchema.parse(checked.content);
  const lint = lintReportSchema.parse(checked.lint);
  return db.transaction(async (tx) => {
    if (!(await isTailorAutoUse(tx as unknown as Db, userId))) return false;
    const rows = await tx
      .select({ id: tailoredResumes.id, status: tailoredResumes.status, untouched: machineWritten })
      .from(tailoredResumes)
      .where(owned(userId, applicationId))
      .for("update");
    if (rows.some((r) => r.status === "APPROVED") || !rows.some((r) => r.id === id && r.status === "DRAFT" && r.untouched)) return false;
    await tx
      .update(tailoredResumes)
      .set({ content, lint, fileKey: checked.fileKey, status: "APPROVED", autoApproved: true, updatedAt: new Date() })
      .where(and(owned(userId, applicationId), eq(tailoredResumes.id, id)));
    return true;
  });
}

/** Of these applications, those whose last run uploaded a resume tailored automatically: application id -> resume id. */
export async function listAutoTailored(db: Db, userId: string, applicationIds: string[]): Promise<Map<string, string>> {
  if (applicationIds.length === 0) return new Map();
  const rows = await db
    .select({ applicationId: tailoredResumes.applicationId, id: tailoredResumes.id })
    .from(tailoredResumes)
    .innerJoin(
      applicationTailoring,
      and(eq(applicationTailoring.applicationId, tailoredResumes.applicationId), eq(applicationTailoring.userId, userId), eq(applicationTailoring.resumeUsed, "TAILORED")),
    )
    .where(
      and(
        eq(tailoredResumes.userId, userId),
        eq(tailoredResumes.status, "APPROVED"),
        eq(tailoredResumes.autoApproved, true),
        inArray(tailoredResumes.applicationId, applicationIds),
      ),
    );
  return new Map(rows.map((r) => [r.applicationId, r.id]));
}

/** An audit note on a running application (a fixed sentence for the code, never content). No-op for someone else's application. */
export async function recordResumeFallbackEvent(db: Db, userId: string, applicationId: string, reason: string): Promise<void> {
  const [mine] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!mine) return;
  await db.insert(applicationEvents).values({
    applicationId,
    fromStatus: "RUNNING",
    toStatus: "RUNNING",
    actor: "WORKER",
    message: `Used your normal resume: ${fallbackReason(reason)}`,
  });
}
