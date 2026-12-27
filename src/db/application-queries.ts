import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications } from "@/db/schema";

export interface LiveSummary {
  id: string;
  status: (typeof applications.$inferSelect)["status"];
  attemptCount: number;
  company: string;
  role: string;
  failureCode: string | null;
  humanActionReason: string | null;
  autoReturn: boolean;
  /** The worker's note on the current handoff (e.g. which answers the AI wrote); only while waiting for a human. */
  humanActionDetail: string | null;
}

/** Owner-scoped, explicit-column read used by the live page and its actions. Null when not found or not yours. */
export async function getOwnedLiveSummary(db: Db, userId: string, applicationId: string): Promise<LiveSummary | null> {
  const [row] = await db
    .select({
      id: applications.id,
      status: applications.status,
      attemptCount: applications.attemptCount,
      company: applications.company,
      role: applications.role,
      failureCode: applications.failureCode,
      humanActionReason: applications.humanActionReason,
      autoReturn: applications.autoReturn,
    })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!row) return null;
  if (row.status !== "AWAITING_HUMAN") return { ...row, humanActionDetail: null };
  // Reached only through the owner-scoped row above.
  const [event] = await db
    .select({ message: applicationEvents.message })
    .from(applicationEvents)
    // Not the notes written during a wait (AWAITING_HUMAN -> AWAITING_HUMAN): this is the handoff's own message.
    .where(and(
      eq(applicationEvents.applicationId, row.id),
      eq(applicationEvents.toStatus, "AWAITING_HUMAN"),
      // Three notes do replace it: the inbox finding nothing, "not submitted yet" and the site's emailed security code.
      or(isNull(applicationEvents.fromStatus), ne(applicationEvents.fromStatus, "AWAITING_HUMAN"), sql`${applicationEvents.metadata}->>'mailLookup' is not null`, sql`${applicationEvents.metadata}->>'notSubmitted' is not null`, sql`${applicationEvents.metadata}->>'securityCode' is not null`),
    ))
    .orderBy(desc(applicationEvents.createdAt))
    .limit(1);
  return { ...row, humanActionDetail: event?.message ?? null };
}
