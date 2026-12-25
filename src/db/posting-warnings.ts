/**
 * A posting that asks for something the user says they do not have. The run notes only what the job asks (a fixed
 * sentence in the application's history); whether it is a problem is decided when it is read, so the saved clearance
 * never leaves setup_answers. Owner-scoped.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications } from "@/db/schema";
import { getSetupRecord } from "@/db/setup-answers";
import { CLEARANCE_WARNING } from "@/domain/posting-requirements";
import type { EeoKeyring } from "@/lib/eeo-crypto";

/** Once per application. No-op for someone else's. */
export async function recordClearanceAsk(db: Db, userId: string, applicationId: string): Promise<void> {
  const [mine] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  if (!mine) return;
  const [noted] = await db
    .select({ id: applicationEvents.id })
    .from(applicationEvents)
    .where(and(eq(applicationEvents.applicationId, applicationId), eq(applicationEvents.message, CLEARANCE_WARNING)))
    .limit(1);
  if (noted) return;
  await db.insert(applicationEvents).values({ applicationId, fromStatus: "RUNNING", toStatus: "RUNNING", actor: "WORKER", message: CLEARANCE_WARNING });
}

/** The applications to warn about: the job asks for a clearance and the user has saved that they hold none. */
export async function listClearanceWarnings(db: Db, userId: string, applicationIds: readonly string[], keyring: EeoKeyring | null): Promise<Set<string>> {
  if (applicationIds.length === 0) return new Set();
  if ((await getSetupRecord(db, userId, keyring)).private.clearanceLevel !== "none") return new Set();
  const rows = await db
    .select({ id: applicationEvents.applicationId })
    .from(applicationEvents)
    .innerJoin(applications, and(eq(applications.id, applicationEvents.applicationId), eq(applications.userId, userId)))
    .where(and(inArray(applicationEvents.applicationId, [...applicationIds]), eq(applicationEvents.message, CLEARANCE_WARNING)));
  return new Set(rows.map((r) => r.id));
}
