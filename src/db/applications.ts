import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { transitionApplication, type Db } from "@/db/application-transitions";
import type { HumanReason } from "@/domain/application-transition";
import { getAutoSubmitAttempt } from "@/db/submissions";
import { applications, candidateProfiles, jobMatches, jobPostings, type ApplicationStatus } from "@/db/schema";
import { isBlockedSite } from "@/domain/job-posting";
import { normalizeJobUrl } from "@/domain/job-url";
import { z } from "zod";

export const newApplicationInput = z.object({
  jobUrl: z.string().trim().min(1).max(2048),
  company: z.string().trim().min(1, "Required").max(200),
  role: z.string().trim().min(1, "Required").max(200),
});

export type CreateResult =
  | { kind: "created"; id: string; attemptCount: number }
  | { kind: "duplicate"; id: string }
  | { kind: "invalid"; error: string }
  | { kind: "no_profile" };

/** Queue a new application for the user's default profile. Duplicate job URLs return the existing row. */
export async function createApplication(
  db: Db,
  userId: string,
  raw: z.infer<typeof newApplicationInput>,
  opts: { fastLane?: boolean; overnightHold?: boolean } = {},
): Promise<CreateResult> {
  const input = newApplicationInput.parse(raw);
  const url = normalizeJobUrl(input.jobUrl);
  if (!url.ok) return { kind: "invalid", error: url.error };
  // The runner would open the link in an automated browser, which gets LinkedIn and Indeed accounts banned.
  if (isBlockedSite(new URL(url.url).hostname)) {
    return {
      kind: "invalid",
      error: "ApplyOS does not automate LinkedIn or Indeed. Paste the company's own application link instead (the page the site's Apply button opens).",
    };
  }

  const [profile] = await db
    .select({ id: candidateProfiles.id })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  if (!profile) return { kind: "no_profile" };

  const [created] = await db
    .insert(applications)
    .values({
      userId,
      candidateProfileId: profile.id,
      jobUrl: url.url,
      jobUrlNormalized: url.normalized,
      company: input.company,
      role: input.role,
      atsProvider: url.ats,
      fastLane: opts.fastLane ?? false,
      overnightHold: opts.overnightHold ?? false,
    })
    .onConflictDoNothing({ target: [applications.userId, applications.jobUrlNormalized] })
    .returning({ id: applications.id, attemptCount: applications.attemptCount });
  if (created) return { kind: "created", id: created.id, attemptCount: created.attemptCount };

  const [existing] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.jobUrlNormalized, url.normalized)))
    .limit(1);
  return { kind: "duplicate", id: existing.id };
}

export interface ApplicationRow {
  id: string;
  company: string;
  role: string;
  jobUrl: string;
  jobUrlNormalized: string;
  /** From the posting the link belongs to; null when no list holds it. */
  location: string | null;
  status: ApplicationStatus;
  humanActionReason: HumanReason | null;
  failureCode: string | null;
  attemptCount: number;
  queuedAt: Date;
  /** Held for the overnight window. */
  overnightHold: boolean;
  /** Queued again by itself (domain/auto-return.ts). */
  autoReturn: boolean;
  /** Queued by first-hour mode. */
  firstHour: boolean;
  /** The user's own. */
  tags: string[];
}

export async function listApplications(db: Db, userId: string, limit = 100): Promise<ApplicationRow[]> {
  const rows = await db
    .select({
      id: applications.id,
      company: applications.company,
      role: applications.role,
      jobUrl: applications.jobUrl,
      jobUrlNormalized: applications.jobUrlNormalized,
      location: applications.location,
      status: applications.status,
      humanActionReason: applications.humanActionReason,
      failureCode: applications.failureCode,
      attemptCount: applications.attemptCount,
      queuedAt: applications.queuedAt,
      overnightHold: applications.overnightHold,
      autoReturn: applications.autoReturn,
      tags: applications.tags,
    })
    .from(applications)
    .where(eq(applications.userId, userId))
    .orderBy(desc(applications.queuedAt))
    .limit(limit);
  // Asked separately: a correlated subquery here would lose the table names on its columns.
  const tagged = await db
    .select({ applicationId: jobMatches.applicationId })
    .from(jobMatches)
    .where(and(eq(jobMatches.userId, userId), isNotNull(jobMatches.firstHourQueuedAt)));
  const firstHour = new Set(tagged.map((t) => t.applicationId));
  const places = rows.length === 0 ? [] : await db
    .select({ url: jobPostings.urlNormalized, location: jobPostings.location })
    .from(jobPostings)
    .where(inArray(jobPostings.urlNormalized, rows.map((r) => r.jobUrlNormalized)));
  const placeOf = new Map(places.filter((p) => p.location).map((p) => [p.url, p.location]));
  return rows.map((r) => ({ ...r, location: placeOf.get(r.jobUrlNormalized) ?? r.location, firstHour: firstHour.has(r.id) }));
}

async function ownedStatus(db: Db, userId: string, id: string) {
  const [row] = await db
    .select({ status: applications.status, attemptCount: applications.attemptCount })
    .from(applications)
    .where(and(eq(applications.id, id), eq(applications.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** QUEUED -> FAILED(CANCELLED). Null if not yours. Throws TransitionConflictError if it is no longer queued. */
export async function cancelQueuedApplication(db: Db, userId: string, id: string) {
  if (!(await ownedStatus(db, userId, id))) return null;
  return transitionApplication(db, {
    id,
    from: "QUEUED",
    to: "FAILED",
    actor: "USER",
    failureCode: "CANCELLED",
    failureReason: "Cancelled by user before it started",
  });
}

/** Retrying an application ApplyOS may already have submitted needs the user to say they checked. */
export class SubmitUnknownError extends Error {
  constructor() {
    super("This application may already have been submitted");
    this.name = "SubmitUnknownError";
  }
}

/** FAILED -> QUEUED (attempt_count + 1). Null if not yours. Throws TransitionConflictError if it is no longer failed. */
export async function retryApplication(db: Db, userId: string, id: string, opts: { checkedNotSubmitted?: boolean } = {}) {
  if (!(await ownedStatus(db, userId, id))) return null;
  if (!opts.checkedNotSubmitted && (await getAutoSubmitAttempt(db, id))) throw new SubmitUnknownError();
  return transitionApplication(db, { id, from: "FAILED", to: "QUEUED", actor: "USER" });
}
