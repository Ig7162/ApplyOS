/**
 * What the X-ray and batch runs need across applications: which queued ones are being held back, and each group's test
 * run (domain/batch-runs.ts). Owner-scoped wherever a user is named.
 */
import { and, eq, gt, inArray, isNull, lte, ne } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, batchCanaries, formXrays, userSettings } from "@/db/schema";
import { canaryDecision, HOLD_MS, hostFamily, questionOverlap, type CanaryDecision, type CanaryResult } from "@/domain/batch-runs";
import { LOOK_DUE_AFTER_MS } from "@/domain/look-turns";
import { neverRead, XRAY_PENDING_MAX_MS } from "@/domain/xray";

/** Queued applications a form read is still holding back (the read is going on, or answers are being waited for). */
export async function xrayWaitingIds(db: Db, now: Date): Promise<Set<string>> {
  const rows = await db
    .select({ id: formXrays.applicationId, state: formXrays.state, waitUntil: formXrays.waitUntil, requestedAt: formXrays.requestedAt })
    .from(formXrays)
    .innerJoin(applications, eq(applications.id, formXrays.applicationId))
    .where(and(isNull(formXrays.releasedAt), ne(formXrays.state, "FAILED"), eq(applications.status, "QUEUED"), eq(applications.fastLane, false)));
  const fresh = now.getTime() - XRAY_PENDING_MAX_MS;
  return new Set(rows.filter((r) => (r.state === "DONE" ? r.waitUntil !== null && r.waitUntil > now : r.requestedAt.getTime() > fresh)).map((r) => r.id));
}

/**
 * Whether a form read has waited long enough to go ahead of ordinary runs. Held-for-tonight applications never count:
 * their reads use idle time. Across users on purpose (the runners are shared); returns only a boolean.
 */
export async function hasDueLook(db: Db, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: formXrays.applicationId })
    .from(formXrays)
    .innerJoin(applications, eq(applications.id, formXrays.applicationId))
    .where(
      and(
        eq(formXrays.state, "QUEUED"), isNull(formXrays.releasedAt),
        lte(formXrays.requestedAt, new Date(now.getTime() - LOOK_DUE_AFTER_MS)),
        gt(formXrays.requestedAt, new Date(now.getTime() - XRAY_PENDING_MAX_MS)),
        eq(applications.status, "QUEUED"), eq(applications.fastLane, false), eq(applications.overnightHold, false),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Applications the look-only reader should still look at: new, ordinary, queued, not yet read. */
export async function xrayUnread(db: Db, limit = 20): Promise<Array<{ id: string; userId: string; url: string }>> {
  const rows = await db
    .select({ id: applications.id, userId: applications.userId, url: applications.jobUrl, enabled: userSettings.xrayEnabled })
    .from(applications)
    .leftJoin(formXrays, eq(formXrays.applicationId, applications.id))
    .leftJoin(userSettings, eq(userSettings.userId, applications.userId))
    .where(
      and(
        eq(applications.status, "QUEUED"), eq(applications.attemptCount, 0), eq(applications.fastLane, false),
        isNull(applications.startedAt), isNull(formXrays.applicationId),
      ),
    )
    .orderBy(applications.createdAt)
    .limit(200);
  return rows.filter((r) => r.enabled !== false && !neverRead(r.url)).slice(0, limit).map(({ id, userId, url }) => ({ id, userId, url }));
}

/** Rows whose read never finished, for applications still queued. */
export async function xrayUnfinished(db: Db, before: Date): Promise<string[]> {
  const rows = await db
    .select({ id: formXrays.applicationId, updatedAt: formXrays.updatedAt })
    .from(formXrays)
    .innerJoin(applications, eq(applications.id, formXrays.applicationId))
    .where(and(eq(applications.status, "QUEUED"), isNull(formXrays.releasedAt), ne(formXrays.state, "DONE"), ne(formXrays.state, "FAILED")))
    .limit(50);
  return rows.filter((r) => r.updatedAt < before).map((r) => r.id);
}

/** How alike an application of this user's is to another of theirs; null when the other is not theirs. */
export async function similarity(db: Db, userId: string, app: { id: string; url: string }, otherId: string): Promise<{ sameFamily: boolean; overlap: number } | null> {
  const [other] = await db.select({ url: applications.jobUrl }).from(applications).where(and(eq(applications.id, otherId), eq(applications.userId, userId))).limit(1);
  if (!other) return null;
  const rows = await db
    .select({ id: formXrays.applicationId, questions: formXrays.questions })
    .from(formXrays)
    .where(and(eq(formXrays.userId, userId), inArray(formXrays.applicationId, [app.id, otherId])));
  const labels = (id: string) => new Set((rows.find((r) => r.id === id)?.questions ?? []).map((q) => q.label.toLowerCase()));
  return { sameFamily: hostFamily(app.url) === hostFamily(other.url), overlap: questionOverlap(labels(app.id), labels(otherId)) };
}

// ---------- the test run of a group ----------

async function canaryRow(db: Db, userId: string, family: string) {
  const [row] = await db.select().from(batchCanaries).where(and(eq(batchCanaries.userId, userId), eq(batchCanaries.family, family))).limit(1);
  return row ?? null;
}

async function writeCanary(db: Db, userId: string, family: string, set: { state: "TESTING" | "PASSED" | "HELD" | "OPEN"; applicationId: string | null; heldUntil: Date | null }, now: Date) {
  await db
    .insert(batchCanaries)
    .values({ userId, family, ...set, updatedAt: now })
    .onConflictDoUpdate({ target: [batchCanaries.userId, batchCanaries.family], set: { ...set, updatedAt: now } });
}

/**
 * May this queued application start, as far as its group's test run goes? "test" also records it as the test, so call
 * it only when the run is about to be claimed. Fast-lane runs never ask.
 */
export async function takeCanaryTurn(db: Db, app: { userId: string; applicationId: string; url: string }, now: Date, record = true): Promise<CanaryDecision> {
  const family = hostFamily(app.url);
  const row = await canaryRow(db, app.userId, family);
  let testRunning = false;
  if (row?.state === "TESTING" && row.applicationId) {
    const [t] = await db.select({ status: applications.status }).from(applications).where(eq(applications.id, row.applicationId)).limit(1);
    testRunning = t?.status === "RUNNING";
  }
  const queued = await db
    .select({ id: applications.id, url: applications.jobUrl, hold: applications.overnightHold, night: applications.overnightNight })
    .from(applications)
    .where(and(eq(applications.userId, app.userId), eq(applications.status, "QUEUED"), eq(applications.fastLane, false)));
  // Runs held for a night that has not released them yet are not part of the group.
  const groupSize = queued.filter((q) => q.id === app.applicationId || ((!q.hold || q.night !== null) && hostFamily(q.url) === family)).length;
  const decision = canaryDecision({ row, applicationId: app.applicationId, testRunning, groupSize, now });
  if (record && decision === "test") await writeCanary(db, app.userId, family, { state: "TESTING", applicationId: app.applicationId, heldUntil: null }, now);
  return decision;
}

/** What a test run showed. Ignored unless this application is the one testing. True when the group is now held. */
export async function recordCanaryResult(db: Db, app: { userId: string; applicationId: string; url: string }, result: CanaryResult, now: Date): Promise<boolean> {
  const family = hostFamily(app.url);
  const row = await canaryRow(db, app.userId, family);
  if (row?.state !== "TESTING" || row.applicationId !== app.applicationId) return false;
  if (result === "failed") {
    await writeCanary(db, app.userId, family, { state: "HELD", applicationId: app.applicationId, heldUntil: new Date(now.getTime() + HOLD_MS) }, now);
    return true;
  }
  await writeCanary(db, app.userId, family, { state: result === "passed" ? "PASSED" : "OPEN", applicationId: null, heldUntil: null }, now);
  return false;
}

export interface HeldGroup {
  family: string;
  heldUntil: Date;
  applicationIds: string[];
}

export async function heldGroups(db: Db, userId: string, now = new Date()): Promise<HeldGroup[]> {
  const rows = await db
    .select({ family: batchCanaries.family, heldUntil: batchCanaries.heldUntil })
    .from(batchCanaries)
    .where(and(eq(batchCanaries.userId, userId), eq(batchCanaries.state, "HELD"), gt(batchCanaries.heldUntil, now)));
  if (rows.length === 0) return [];
  const queued = await db
    .select({ id: applications.id, url: applications.jobUrl })
    .from(applications)
    .where(and(eq(applications.userId, userId), eq(applications.status, "QUEUED"), eq(applications.fastLane, false)));
  return rows.flatMap((r) => {
    const applicationIds = queued.filter((q) => hostFamily(q.url) === r.family).map((q) => q.id);
    return r.heldUntil && applicationIds.length > 0 ? [{ family: r.family, heldUntil: r.heldUntil, applicationIds }] : [];
  });
}

/**
 * The user's way out of a hold. "all": run the whole group ("Run anyway"). "test": try one more and hold again if it
 * goes wrong too. False when this user holds no such group.
 */
export async function liftHold(db: Db, userId: string, family: string, how: "all" | "test", now = new Date()): Promise<boolean> {
  const row = await canaryRow(db, userId, family);
  if (row?.state !== "HELD") return false;
  await writeCanary(db, userId, family, { state: how === "all" ? "PASSED" : "TESTING", applicationId: null, heldUntil: null }, now);
  return true;
}
