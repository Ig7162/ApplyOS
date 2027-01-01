/** Owner-scoped reads for the ready page (/applications/<id>/ready). Report entries hold personal data: never log them. */
import { getJobSearches } from "@/db/job-searches";
import { and, desc, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getFitProfile } from "@/db/jobs";
import { getProof, type StoredProof } from "@/db/form-proofs";
import { getRunReport, type RunReport } from "@/db/run-reports";
import { getAutoSubmitAttempt } from "@/db/submissions";
import { isSubmitLocked } from "@/db/submit-lock";
import { getLatestTailored, getTailoringState, getTailorSubject } from "@/db/tailored-resumes";
import { applicationEvents, applications, jobPostings, type ApplicationStatus } from "@/db/schema";
import { attachedResume } from "@/domain/answer-source";
import { allEntries, requiredLeft } from "@/domain/fill-report";
import { vagueInBullet } from "@/domain/vague-claims";
import { bestScoreFit, type FitResult } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { NO_BUTTON_REASONS, noButtonWhy, type NoButtonWhy } from "@/domain/submit-button";
import { SUBMIT_LOCKED } from "@/domain/submit-lock";
import { SECURITY_CODE_KEY, SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import { CAN_SUBMIT_KEY, SUBMIT_BUTTON_KEY, SUBMIT_NOTE_KEY, submitNoteSchema, type SubmitNote } from "@/domain/submit-now";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { draftView } from "@/lib/tailor-view";

export interface SubmitState {
  status: ApplicationStatus;
  failureCode: string | null;
  humanActionReason: string | null;
  attemptCount: number;
  company: string;
  role: string;
  /** The current handoff's worker can press Submit for this form. */
  canSubmit: boolean;
  /** The submit lock is on: nothing is sent (domain/submit-lock.ts). */
  locked?: boolean;
  /** Submit was already pressed once on this application. */
  pressed: boolean;
  /** Greenhouse is asking for the code it emailed: no Submit of ours. */
  securityCode?: boolean;
  /** How the last tap of this handoff ended, when it did not submit. */
  note: SubmitNote | null;
  /** Why ApplyOS has no single Submit button to press, as last seen in this handoff. */
  noButton?: NoButtonWhy | null;
  /** The current attempt's form check. Absent = not checked. */
  proof?: StoredProof | null;
}

export async function getSubmitState(db: Db, userId: string, applicationId: string): Promise<SubmitState | null> {
  const [app] = await db
    .select({
      status: applications.status, failureCode: applications.failureCode, humanActionReason: applications.humanActionReason,
      attemptCount: applications.attemptCount, company: applications.company, role: applications.role,
    })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!app) return null;
  let canSubmit = false;
  let note: SubmitNote | null = null;
  let securityCode = false;
  /** The newest word on the button wins: undefined = nothing said. */
  let button: NoButtonWhy | null | undefined;
  if (app.status === "AWAITING_HUMAN") {
    // Reached only through the owner-scoped row above. Newest first, back to the current handoff.
    const events = await db
      .select({ from: applicationEvents.fromStatus, to: applicationEvents.toStatus, metadata: applicationEvents.metadata })
      .from(applicationEvents)
      .where(eq(applicationEvents.applicationId, applicationId))
      .orderBy(desc(applicationEvents.createdAt))
      .limit(30);
    for (const e of events) {
      const meta = (e.metadata ?? {}) as Record<string, unknown>;
      const said = meta[SUBMIT_BUTTON_KEY];
      securityCode ||= meta[SECURITY_CODE_KEY] === true;
      const tapped = submitNoteSchema.safeParse(meta[SUBMIT_NOTE_KEY]).data;
      if (button === undefined && typeof said === "string") button = said in NO_BUTTON_REASONS ? (said as NoButtonWhy) : null;
      if (button === undefined) button = tapped?.reasons.map(noButtonWhy).find((why) => why !== null);
      if (e.to === "AWAITING_HUMAN" && e.from !== "AWAITING_HUMAN") {
        canSubmit = meta[CAN_SUBMIT_KEY] === true;
        break;
      }
      note ??= submitNoteSchema.safeParse(meta[SUBMIT_NOTE_KEY]).data ?? null;
    }
  }
  const pressed = (await getAutoSubmitAttempt(db, applicationId)) !== null;
  return { ...app, locked: await isSubmitLocked(db, userId), securityCode, canSubmit, pressed, note, noButton: button ?? null, proof: await getProof(db, userId, applicationId) };
}

export interface ReadyView extends SubmitState {
  /** Null when the job feed does not know the posting. */
  fit: number | null;
  /** Why it scores that, most important first. */
  fitReasons: FitResult["reasons"];
  report: RunReport | null;
  /** Which resume is on the form, going by the file that went up. */
  resume: ReturnType<typeof attachedResume>;
  /** A tailored version was approved, but another file is on the form. */
  approvedUnused: boolean;
  /** Only when an approved tailored version is what is on the form. */
  tailored: {
    /** The tailored resume was edited after this file went up. */
    newer: boolean;
    allVerified: boolean;
    needsLook: number;
    ownClaims: number;
    saysMore: number;
    /** The file on the form was recorded, so what was checked is what went up. */
    recorded: boolean;
    /** Only the bullets whose wording differs from the profile's. */
    changed: {
      where: string;
      original: string;
      text: string;
      /** Phrases the bullet it was made from does not show (domain/vague-claims.ts). */
      vague: string[];
    }[];
  } | null;
}

async function fitFor(db: Db, userId: string, applicationId: string, now: Date): Promise<FitResult | null> {
  const copies = await db
    .select({ posting: jobPostings })
    .from(applications)
    .innerJoin(jobPostings, eq(jobPostings.urlNormalized, applications.jobUrlNormalized))
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
  const posting = (copies.find((c) => c.posting.closedAt === null) ?? copies[0])?.posting;
  if (!posting) return null;
  const [criteria, profile] = await Promise.all([getJobSearches(db, userId), getFitProfile(db, userId, now)]);
  if (!criteria || !profile) return null;
  const signals = jobSignalsSchema.safeParse(posting.signals);
  return bestScoreFit({ ...posting, signals: signals.success ? signals.data : null }, criteria, profile);
}

async function tailoredBadge(db: Db, userId: string, applicationId: string, on: ReadyView["resume"]): Promise<Pick<ReadyView, "tailored" | "approvedUnused">> {
  const [row, state, subject] = await Promise.all([
    getLatestTailored(db, userId, applicationId),
    getTailoringState(db, userId, applicationId),
    getTailorSubject(db, userId, applicationId),
  ]);
  const approved = row?.status === "APPROVED";
  // The file that went up decides. Forms filled before that was recorded go by what the run noted.
  const used = on?.file ? on.file.tailored : state?.resumeUsed === "TAILORED" || state?.resumeUsed === "SWAPPED";
  if (!row || !subject || !used || !(approved || on?.file)) return { tailored: null, approvedUnused: approved && !used };
  const { content, verification: { allVerified, needsLook, ownClaims, saysMore } } = draftView(row, subject.source, subject.company);
  const changed = [
    ...content.experience.map((e) => ({ where: e.company, bullets: e.bullets })),
    ...content.projects.map((e) => ({ where: e.name, bullets: e.bullets })),
  ].flatMap((e) => e.bullets.filter((b) => b.text !== b.original).map((b) => ({ where: e.where, original: b.original, text: b.text, vague: vagueInBullet(b.text, b.original) })));
  return { tailored: { newer: on?.file ? on.file.key !== row.fileKey : false, allVerified, needsLook, ownClaims, saysMore, recorded: on?.file !== undefined && on?.file !== null, changed }, approvedUnused: false };
}

export async function getReadyView(db: Db, userId: string, applicationId: string, keyring: EeoKeyring | null, now = new Date()): Promise<ReadyView | null> {
  const state = await getSubmitState(db, userId, applicationId);
  if (!state) return null;
  const [fit, report] = await Promise.all([fitFor(db, userId, applicationId, now), getRunReport(db, userId, applicationId, keyring)]);
  const resume = report?.readable ? attachedResume(allEntries(report.view)) : null;
  return { ...state, fit: fit?.score ?? null, fitReasons: fit?.reasons ?? [], report, resume, ...(await tailoredBadge(db, userId, applicationId, resume)) };
}

export const noButtonMessage = (why: NoButtonWhy): string => `${NO_BUTTON_REASONS[why]}. Open the live view and press it yourself.`;

export type SubmitOffer = { offer: true } | { offer: false; why: string };

/** Whether "Submit" may be offered. The worker reads the form again before it presses anything. */
export function submitOffer(s: Pick<SubmitState, "status" | "humanActionReason" | "canSubmit" | "pressed" | "noButton" | "proof" | "securityCode" | "locked">, report: RunReport | null): SubmitOffer {
  const no = (why: string): SubmitOffer => ({ offer: false, why });
  if (s.status !== "AWAITING_HUMAN" || s.humanActionReason !== "FINAL_REVIEW") return no("This application isn't waiting at the final review.");
  if (s.locked) return no(SUBMIT_LOCKED);
  if (s.securityCode) return no(SECURITY_CODE_MESSAGE);
  if (s.pressed) return no("Submit was already pressed once. Check your email before pressing it again.");
  if (!s.canSubmit) return no("Submit this one in the live view.");
  if (!report?.readable) return no("The filled answers can't be read, so check the form in the live view.");
  const left = requiredLeft(report.view);
  if (left > 0) return no(`${left} required ${left === 1 ? "field is" : "fields are"} still empty.`);
  if (s.noButton) return no(noButtonMessage(s.noButton));
  if (!s.proof?.proven) return no("The form hasn't been checked, so look it over and submit it in the live view.");
  return { offer: true };
}
