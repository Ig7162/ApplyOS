import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications } from "@/db/schema";

/** Owner-scoped facts for "Copy diagnostics": no job URL, no event messages, no profile data. Null when not yours. */
export async function getDiagnosticsFacts(db: Db, userId: string, applicationId: string) {
  const [app] = await db
    .select({
      status: applications.status,
      attempt: applications.attemptCount,
      failureCode: applications.failureCode,
      failureReason: applications.failureReason,
      createdAt: applications.createdAt,
      updatedAt: applications.updatedAt,
    })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!app) return null;
  // Reached only through the owner-scoped row above.
  const events = await db
    .select({ at: applicationEvents.createdAt, from: applicationEvents.fromStatus, to: applicationEvents.toStatus, actor: applicationEvents.actor })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(asc(applicationEvents.createdAt))
    .limit(100);
  return { ...app, events };
}
