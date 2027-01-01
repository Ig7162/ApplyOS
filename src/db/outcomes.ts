/** Owner-scoped reads and writes for recorded outcomes (domain/outcomes.ts, domain/fast-loop.ts). Never log notes or names. */
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { createOutreachDraft } from "@/db/outreach-transitions";
import { getOvernightSettings } from "@/db/overnight-settings";
import { applicationOutcomes, applications, candidateProfiles, jobPostings, startupCompanies } from "@/db/schema";
import { companyKey } from "@/domain/company-match";
import { companyHistories, estimateSpeed, type CompanyHistory, type SpeedEstimate, type StartupPrior } from "@/domain/fast-loop";
import {
  currentStage, dateProblem, daysBetween, expediteMessage, localDay, namesOfferCompany, outcomeInput, stageProblem,
  type OutcomeStage,
} from "@/domain/outcomes";
import { zonedToUtc } from "@/domain/ics";
import { offerDeadlineMessage, type PushMessage } from "@/domain/push-messages";
import { z } from "zod";
import { emailAddress, linkedinUrl, singleLine } from "@/domain/outreach-schemas";

export interface Outcome {
  applicationId: string;
  stage: OutcomeStage;
  at: Date;
  note: string | null;
  offerDeadline: string | null;
  interviewAt: Date | null;
}

const columns = {
  applicationId: applicationOutcomes.applicationId,
  stage: applicationOutcomes.stage,
  at: applicationOutcomes.at,
  note: applicationOutcomes.note,
  offerDeadline: applicationOutcomes.offerDeadline,
  interviewAt: applicationOutcomes.interviewAt,
};

/** By application id, oldest first. */
export async function listOutcomes(db: Db, userId: string, ids?: readonly string[]): Promise<Map<string, Outcome[]>> {
  const out = new Map<string, Outcome[]>();
  if (ids && ids.length === 0) return out;
  const rows = await db
    .select(columns)
    .from(applicationOutcomes)
    .where(and(eq(applicationOutcomes.userId, userId), ids ? inArray(applicationOutcomes.applicationId, [...ids]) : undefined))
    .orderBy(asc(applicationOutcomes.at), asc(applicationOutcomes.createdAt));
  for (const r of rows) out.set(r.applicationId, [...(out.get(r.applicationId) ?? []), r]);
  return out;
}

export type RecordResult = { ok: true; stage: OutcomeStage; offerDeadline: string | null } | { ok: false; error: string };

export async function recordOutcome(db: Db, userId: string, raw: unknown, now = new Date()): Promise<RecordResult> {
  const parsed = outcomeInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request." };
  const input = parsed.data;
  const { timeZone } = await getOvernightSettings(db, userId);
  return db.transaction(async (tx): Promise<RecordResult> => {
    // Locked, so two tabs cannot record stages that contradict each other.
    const [app] = await tx
      .select({ status: applications.status, submittedAt: applications.submittedAt })
      .from(applications)
      .where(and(eq(applications.id, input.applicationId), eq(applications.userId, userId)))
      .for("update");
    if (!app) return { ok: false, error: "Application not found." };
    if (app.status !== "SUBMITTED" || !app.submittedAt) return { ok: false, error: "Only a submitted application has a status to update." };
    const have = (await listOutcomes(tx, userId, [input.applicationId])).get(input.applicationId) ?? [];
    const today = localDay(now, timeZone);
    const problem = stageProblem(have.map((h) => h.stage), input.stage) ?? dateProblem(input, localDay(app.submittedAt, timeZone), today);
    if (problem) return { ok: false, error: problem };

    let interviewAt: Date | undefined;
    if (input.interviewAt) {
      if (input.stage !== "INTERVIEW") return { ok: false, error: "An interview time only goes with an interview." };
      const when = zonedToUtc(input.interviewAt, timeZone);
      if (!when) return { ok: false, error: "Not a real date and time." };
      if (when < app.submittedAt || daysBetween(today, localDay(when, timeZone)) > 365) return { ok: false, error: "Check the interview date." };
      interviewAt = when;
    }

    // A past day is taken as its noon, never earlier than the submission itself.
    const at = input.on && input.on < today ? new Date(Math.max(Date.parse(`${input.on}T12:00:00Z`), app.submittedAt.getTime())) : now;
    const existing = have.find((h) => h.stage === input.stage);
    const set = {
      ...(input.on ? { at } : {}),
      ...(input.note ? { note: input.note } : {}),
      ...(input.offerDeadline ? { offerDeadline: input.offerDeadline } : {}),
      ...(interviewAt ? { interviewAt } : {}),
    };
    if (!existing) {
      await tx.insert(applicationOutcomes).values({ userId, applicationId: input.applicationId, stage: input.stage, at, ...set });
    } else if (Object.keys(set).length > 0) {
      await tx.update(applicationOutcomes).set(set).where(and(
        eq(applicationOutcomes.userId, userId), eq(applicationOutcomes.applicationId, input.applicationId), eq(applicationOutcomes.stage, input.stage),
      ));
    }
    return { ok: true, stage: input.stage, offerDeadline: input.offerDeadline ?? existing?.offerDeadline ?? null };
  });
}

/** Removes the stage recorded last (a mistake). */
export async function undoLastOutcome(db: Db, userId: string, applicationId: string): Promise<boolean> {
  const [last] = await db
    .select({ id: applicationOutcomes.id })
    .from(applicationOutcomes)
    .where(and(eq(applicationOutcomes.userId, userId), eq(applicationOutcomes.applicationId, applicationId)))
    .orderBy(desc(applicationOutcomes.createdAt))
    .limit(1);
  if (!last) return false;
  await db.delete(applicationOutcomes).where(and(eq(applicationOutcomes.id, last.id), eq(applicationOutcomes.userId, userId)));
  return true;
}

/* ---------------------------------- speed --------------------------------- */

export async function getCompanyHistories(db: Db, userId: string): Promise<Map<string, CompanyHistory>> {
  const rows = await db
    .select({
      applicationId: applications.id, company: applications.company, submittedAt: applications.submittedAt,
      stage: applicationOutcomes.stage, at: applicationOutcomes.at,
    })
    .from(applicationOutcomes)
    .innerJoin(applications, eq(applications.id, applicationOutcomes.applicationId))
    .where(and(eq(applicationOutcomes.userId, userId), eq(applications.userId, userId)));
  return companyHistories(rows.flatMap((r) => (r.submittedAt ? [{ ...r, submittedAt: r.submittedAt }] : [])));
}

/** Startup-list facts by normalized job URL, for postings from a startup's own board. */
async function startupsByUrl(db: Db, urls: readonly string[]): Promise<Map<string, StartupPrior>> {
  if (urls.length === 0) return new Map();
  const rows = await db
    .select({ url: jobPostings.urlNormalized, teamSize: startupCompanies.teamSize })
    .from(jobPostings)
    .innerJoin(startupCompanies, eq(startupCompanies.sourceId, jobPostings.sourceId))
    .where(inArray(jobPostings.urlNormalized, [...new Set(urls)]));
  return new Map(rows.map((r) => [r.url, { teamSize: r.teamSize }]));
}

/** By application id. */
export async function speedForApplications(db: Db, userId: string, ids: readonly string[]): Promise<Map<string, SpeedEstimate>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: applications.id, company: applications.company, url: applications.jobUrlNormalized })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.id, [...ids])));
  const [histories, startups] = await Promise.all([getCompanyHistories(db, userId), startupsByUrl(db, rows.map((r) => r.url))]);
  return new Map(rows.map((r) => [r.id, estimateSpeed(histories.get(companyKey(r.company)), startups.get(r.url))]));
}

/* ------------------------------ offer leverage ---------------------------- */

export interface LiveOffer {
  applicationId: string;
  company: string;
  deadline: string;
  daysLeft: number;
}

export interface NudgeCandidate {
  applicationId: string;
  company: string;
  role: string;
  interviewing: boolean;
}

/**
 * Offers still open with a deadline, and the other submitted applications worth asking to speed up: no offer, rejection
 * or withdrawal yet, and not at a company that made an offer (the note would name it).
 */
export async function getOfferLeverage(db: Db, userId: string, now = new Date()): Promise<{ offers: LiveOffer[]; candidates: NudgeCandidate[] }> {
  const { timeZone } = await getOvernightSettings(db, userId);
  const today = localDay(now, timeZone);
  const all = await listOutcomes(db, userId);
  if (![...all.values()].some((list) => list.some((o) => o.stage === "OFFER"))) return { offers: [], candidates: [] };
  const apps = await db
    .select({ id: applications.id, company: applications.company, role: applications.role })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "SUBMITTED")))
    .orderBy(desc(applications.submittedAt));
  const stagesOf = (id: string) => (all.get(id) ?? []).map((o) => o.stage);
  const offers = apps.flatMap((a) => {
    const deadline = all.get(a.id)?.find((o) => o.stage === "OFFER")?.offerDeadline;
    if (currentStage(stagesOf(a.id)) !== "OFFER" || !deadline || deadline < today) return [];
    return [{ applicationId: a.id, company: a.company, deadline, daysLeft: daysBetween(today, deadline) }];
  }).sort((a, b) => a.deadline.localeCompare(b.deadline));
  if (offers.length === 0) return { offers, candidates: [] };
  const offerCompanies = apps.filter((a) => stagesOf(a.id).includes("OFFER")).map((a) => a.company);
  const taken = new Set(offerCompanies.map(companyKey));
  const candidates = apps
    .filter((a) => !taken.has(companyKey(a.company)) && !["OFFER", "REJECTED", "WITHDRAWN"].includes(currentStage(stagesOf(a.id)) ?? ""))
    .map((a) => ({ applicationId: a.id, company: a.company, role: a.role, interviewing: stagesOf(a.id).includes("INTERVIEW") }))
    .sort((a, b) => Number(b.interviewing) - Number(a.interviewing));
  return { offers, candidates };
}

export const expediteInput = z.discriminatedUnion("channel", [
  z.object({ applicationId: z.string().uuid(), channel: z.literal("EMAIL"), recruiterName: singleLine, recruiterEmail: emailAddress }),
  z.object({ applicationId: z.string().uuid(), channel: z.literal("LINKEDIN"), recruiterName: singleLine, recruiterLinkedinUrl: linkedinUrl }),
]);

/** Saves an ordinary outreach DRAFT: nothing is sent without approval, and LinkedIn is copy-and-send. */
export async function createExpediteDraft(db: Db, userId: string, raw: unknown, now = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = expediteInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: "Enter their name and a valid email or LinkedIn profile link." };
  const input = parsed.data;
  const { offers, candidates } = await getOfferLeverage(db, userId, now);
  const target = candidates.find((c) => c.applicationId === input.applicationId);
  if (!target) return { ok: false, error: "There is no open offer deadline for that application." };
  const [profile] = await db
    .select({ resume: candidateProfiles.resumeData })
    .from(applications)
    .innerJoin(candidateProfiles, eq(candidateProfiles.id, applications.candidateProfileId))
    .where(and(eq(applications.id, target.applicationId), eq(applications.userId, userId), eq(candidateProfiles.userId, userId)));
  const offerCompanies = offers.map((o) => o.company);
  const text = (role: string) => expediteMessage({
    channel: input.channel, recruiterName: input.recruiterName, company: target.company, role, fullName: profile?.resume.basics.fullName ?? "",
  });
  // A role title can itself name the other company ("... for Acme integrations").
  const note = text(namesOfferCompany(target.role, offerCompanies) ? "2" : target.role);
  if (namesOfferCompany(`${note.subject ?? ""} ${note.message}`, offerCompanies)) {
    return { ok: false, error: "That note would name the company that made your offer. Write this one yourself under Outreach." };
  }
  await createOutreachDraft(db, userId, "SYSTEM", {
    ...input,
    ...(note.subject ? { subject: note.subject } : {}),
    generatedMessage: note.message,
  });
  return { ok: true };
}

/** Once per offer. The claim is given back if no device got it (quiet hours, push off), so a later save can try again. */
export async function notifyOfferDeadline(
  db: Db,
  userId: string,
  applicationId: string,
  send: (userId: string, message: PushMessage) => Promise<{ sent: number }>,
  now = new Date(),
): Promise<boolean> {
  const { offers, candidates } = await getOfferLeverage(db, userId, now);
  const offer = offers.find((o) => o.applicationId === applicationId);
  if (!offer || candidates.length === 0) return false;
  const mine = and(
    eq(applicationOutcomes.userId, userId), eq(applicationOutcomes.applicationId, applicationId), eq(applicationOutcomes.stage, "OFFER"),
  );
  const claimed = await db.update(applicationOutcomes).set({ notifiedAt: now }).where(and(mine, isNull(applicationOutcomes.notifiedAt))).returning({ id: applicationOutcomes.id });
  if (claimed.length === 0) return false;
  const result = await send(userId, offerDeadlineMessage(offer.daysLeft, candidates.length));
  if (result.sent > 0) return true;
  await db.update(applicationOutcomes).set({ notifiedAt: null }).where(mine);
  return false;
}
