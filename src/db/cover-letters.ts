/** All cover letter storage. Every query is scoped by userId. Content holds personal data: never log it. */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications, applicationTailoring, candidateProfiles, coverLetters, resumeFacts, tailoredResumes, userSettings } from "@/db/schema";
import { resumeDataSchema, type ResumeData } from "@/db/types";
import { coverLetterModeSchema, DEFAULT_COVER_SETTINGS, letterContentSchema, letterLintSchema, type CoverLetterSettings, type LetterContent, type LetterLint } from "@/domain/cover-letter";
import { EMPTY_RESUME_FACTS, resumeFactsSchema, type ResumeFacts } from "@/domain/resume-facts";
import { tailoredResumeSchema, type TailoredResume } from "@/domain/resume-tailor";

export async function getCoverSettings(db: Db, userId: string): Promise<CoverLetterSettings> {
  const [row] = await db
    .select({ mode: userSettings.coverLetterMode, autoUse: userSettings.coverLetterAutoUse, includeLinks: userSettings.coverLetterIncludeLinks, includeContact: userSettings.coverLetterIncludeContact })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  if (!row) return DEFAULT_COVER_SETTINGS;
  return { ...row, mode: coverLetterModeSchema.catch("off").parse(row.mode) };
}

export async function saveCoverSettings(db: Db, userId: string, s: CoverLetterSettings): Promise<void> {
  const patch = {
    coverLetterMode: coverLetterModeSchema.parse(s.mode),
    // Switching letters off also switches automatic use off, so it cannot come back by itself later.
    coverLetterAutoUse: s.mode !== "off" && s.autoUse,
    coverLetterIncludeLinks: s.includeLinks,
    coverLetterIncludeContact: s.includeContact,
  };
  await db.insert(userSettings).values({ userId, ...patch }).onConflictDoUpdate({ target: userSettings.userId, set: { ...patch, updatedAt: new Date() } });
}

export type CoverFormState = "SENDING" | "ON_FORM" | "WAITING" | "FAILED" | "BUSY";

export interface CoverLetterRow {
  id: string;
  applicationId: string;
  status: "DRAFT" | "APPROVED" | "REJECTED";
  /** Null until the first draft is written. */
  content: LetterContent | null;
  lint: LetterLint | null;
  autoApproved: boolean;
  version: number;
  /** "QUEUED" while being written, a failure code after one, else null. */
  generation: string | null;
  formState: CoverFormState | null;
  updatedAt: Date;
}

const columns = {
  id: coverLetters.id,
  applicationId: coverLetters.applicationId,
  status: coverLetters.status,
  content: coverLetters.content,
  lint: coverLetters.lint,
  autoApproved: coverLetters.autoApproved,
  version: coverLetters.version,
  generation: coverLetters.generation,
  formState: coverLetters.formState,
  updatedAt: coverLetters.updatedAt,
};
const mine = (userId: string, applicationId: string) => and(eq(coverLetters.userId, userId), eq(coverLetters.applicationId, applicationId));

export async function getCoverLetter(db: Db, userId: string, applicationId: string): Promise<CoverLetterRow | null> {
  const [row] = await db.select(columns).from(coverLetters).where(mine(userId, applicationId)).limit(1);
  if (!row) return null;
  return {
    ...row,
    content: row.content ? letterContentSchema.parse(row.content) : null,
    lint: row.lint ? letterLintSchema.parse(row.lint) : null,
    formState: row.formState as CoverFormState | null,
  };
}

const ownsApplication = async (db: Db, userId: string, applicationId: string) =>
  (await db.select({ id: applications.id }).from(applications).where(and(eq(applications.id, applicationId), eq(applications.userId, userId))).limit(1)).length > 0;

/** Creates the row if needed. False when the application is not this user's. */
export async function setCoverState(db: Db, userId: string, applicationId: string, patch: { generation?: string | null; formState?: CoverFormState | null }): Promise<boolean> {
  if (!(await ownsApplication(db, userId, applicationId))) return false;
  await db
    .insert(coverLetters)
    .values({ userId, applicationId, ...patch })
    .onConflictDoUpdate({ target: coverLetters.applicationId, set: { ...patch, updatedAt: new Date() }, setWhere: eq(coverLetters.userId, userId) });
  return true;
}

/**
 * Stores a newly written draft (never approved). `expectedVersion` is the version seen when writing began: a letter the
 * user edited or approved meanwhile is left alone. Returns the new version, or null.
 */
export async function saveNewLetter(
  db: Db,
  input: { userId: string; applicationId: string; content: LetterContent; lint: LetterLint; expectedVersion: number },
): Promise<number | null> {
  const values = { content: letterContentSchema.parse(input.content), lint: letterLintSchema.parse(input.lint), status: "DRAFT" as const, autoApproved: false, generation: null, formState: null };
  const [row] = await db
    .update(coverLetters)
    .set({ ...values, version: input.expectedVersion + 1, updatedAt: new Date() })
    .where(and(mine(input.userId, input.applicationId), eq(coverLetters.version, input.expectedVersion)))
    .returning({ version: coverLetters.version });
  return row?.version ?? null;
}

/** Compare-and-swap on the version the user was looking at. */
export async function updateLetter(
  db: Db,
  input: { userId: string; applicationId: string; expectedVersion: number; content: LetterContent; lint: LetterLint; status: "DRAFT" | "APPROVED" | "REJECTED" },
): Promise<number | null> {
  const [row] = await db
    .update(coverLetters)
    .set({
      content: letterContentSchema.parse(input.content), lint: letterLintSchema.parse(input.lint), status: input.status, autoApproved: false,
      version: input.expectedVersion + 1, updatedAt: new Date(),
    })
    .where(and(mine(input.userId, input.applicationId), eq(coverLetters.version, input.expectedVersion)))
    .returning({ version: coverLetters.version });
  return row?.version ?? null;
}

/** "Use automatically": refused when the setting went off, the draft moved on or it has any finding. */
export async function autoApproveLetter(db: Db, userId: string, applicationId: string, version: number): Promise<boolean> {
  const settings = await getCoverSettings(db, userId);
  if (settings.mode === "off" || !settings.autoUse) return false;
  const row = await getCoverLetter(db, userId, applicationId);
  if (!row || row.version !== version || row.status !== "DRAFT" || !row.content || !row.lint || row.lint.issues.length > 0) return false;
  const done = await db
    .update(coverLetters)
    .set({ status: "APPROVED", autoApproved: true, updatedAt: new Date() })
    .where(and(mine(userId, applicationId), eq(coverLetters.version, version), eq(coverLetters.status, "DRAFT")))
    .returning({ id: coverLetters.id });
  return done.length > 0;
}

export interface CoverSubject {
  resume: ResumeData;
  facts: ResumeFacts;
  /** The approved tailored resume of this application, if any. */
  tailored: TailoredResume | null;
  company: string;
  role: string;
  jobUrl: string;
  posting: string;
}

export async function getCoverSubject(db: Db, userId: string, applicationId: string): Promise<CoverSubject | null> {
  const [row] = await db
    .select({ company: applications.company, role: applications.role, jobUrl: applications.jobUrl, resumeData: candidateProfiles.resumeData, facts: resumeFacts.data, posting: applicationTailoring.postingText })
    .from(applications)
    .innerJoin(candidateProfiles, and(eq(candidateProfiles.id, applications.candidateProfileId), eq(candidateProfiles.userId, userId)))
    .leftJoin(resumeFacts, and(eq(resumeFacts.candidateProfileId, candidateProfiles.id), eq(resumeFacts.userId, userId)))
    .leftJoin(applicationTailoring, and(eq(applicationTailoring.applicationId, applications.id), eq(applicationTailoring.userId, userId)))
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!row) return null;
  const resume = resumeDataSchema.safeParse(row.resumeData);
  if (!resume.success) return null;
  const facts = resumeFactsSchema.safeParse(row.facts ?? EMPTY_RESUME_FACTS);
  const [approved] = await db
    .select({ content: tailoredResumes.content })
    .from(tailoredResumes)
    .where(and(eq(tailoredResumes.userId, userId), eq(tailoredResumes.applicationId, applicationId), eq(tailoredResumes.status, "APPROVED")))
    .limit(1);
  const tailored = approved ? tailoredResumeSchema.safeParse(approved.content) : null;
  return {
    resume: resume.data, facts: facts.success ? facts.data : EMPTY_RESUME_FACTS, tailored: tailored?.success ? tailored.data : null,
    company: row.company, role: row.role, jobUrl: row.jobUrl, posting: row.posting ?? "",
  };
}

/** An audit note on a waiting run. No content. No-op for someone else's application. */
export async function recordCoverEvent(db: Db, userId: string, applicationId: string, message: string): Promise<void> {
  if (!(await ownsApplication(db, userId, applicationId))) return;
  await db.insert(applicationEvents).values({ applicationId, fromStatus: "AWAITING_HUMAN", toStatus: "AWAITING_HUMAN", actor: "WORKER", message });
}
