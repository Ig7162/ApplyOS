import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { transitionApplication } from "@/db/application-transitions";
import { claimDigest, listNotifications, saveFeedSettings } from "@/db/feed";
import { getRunsUsedToday } from "@/db/run-quota";
import { applications, jobPostings, jobSources, preparedApplications, submissions } from "@/db/schema";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import {
  announcePrepared, countPreparedForUser, discardPrepared, expirePreparedAnswers, getHoldSettings, listPrepared, loadPrepared, resumePrepared, savePrepared, noteUserActivity, restoreArchived,
  setKeepOpenSeconds, type SavePrepared,
} from "./prepared";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

const keyring = { current: parseEeoKey("a".repeat(64)), previous: [] };
const saved = (userId: string, applicationId: string, over: Partial<SavePrepared> = {}): SavePrepared => ({
  userId, applicationId, attempt: 0, reason: "UNKNOWN_FIELD", humanTouched: true, tailoredResumeId: null,
  needs: ["GPA"], notes: [], answers: [{ labelKey: "city", kind: "text", values: ["SECRET-CITY"], origin: "rules" }], ...over,
});

async function parked(key: typeof keyring | null = keyring, now = new Date()) {
  const s = await seedApplication(db);
  const userId = s.user.id;
  await db.update(applications).set({ status: "FAILED", failureCode: "PREPARED", failureReason: "Prepared", failedAt: now }).where(eq(applications.id, s.app.id));
  await savePrepared(db, saved(userId, s.app.id), key, now);
  return { userId, id: s.app.id, normalized: s.app.jobUrlNormalized };
}
const row = async (id: string) => (await db.select().from(preparedApplications).where(eq(preparedApplications.applicationId, id)))[0];
const status = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;

describe("storage", () => {
  it("encrypts the answers, and only the owner can read them back", async () => {
    const p = await parked();
    expect(JSON.stringify(await row(p.id))).not.toContain("SECRET-CITY");
    expect((await loadPrepared(db, p.userId, p.id, keyring))?.answers[0]?.values).toEqual(["SECRET-CITY"]);
    const other = await parked();
    expect(await loadPrepared(db, other.userId, p.id, keyring)).toBeNull();
    expect(await savePrepared(db, saved(other.userId, p.id), keyring)).toBe(false);
  });

  it("stores no answers without a key", async () => {
    const p = await parked(null);
    expect((await row(p.id))?.answers).toBeNull();
    expect((await listPrepared(db, p.userId))[0]).toMatchObject({ saved: false, needs: ["GPA"] });
  });

  it("drops the answers after 30 days but keeps the application prepared", async () => {
    const old = await parked(keyring, new Date(Date.now() - 31 * 86_400_000));
    const fresh = await parked();
    expect(await expirePreparedAnswers(db)).toBeGreaterThan(0);
    expect((await row(old.id))?.answers).toBeNull();
    expect((await row(fresh.id))?.answers).not.toBeNull();
    expect(await listPrepared(db, old.userId)).toHaveLength(1);
  });

  it("is deleted on submit", async () => {
    const p = await parked();
    await resumePrepared(db, p.userId, p.id);
    await transitionApplication(db, { id: p.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
    await transitionApplication(db, { id: p.id, from: "RUNNING", to: "SUBMITTED", actor: "WORKER" });
    expect(await row(p.id)).toBeUndefined();
  });
});

describe("list, open and discard", () => {
  it("open queues a new attempt once, without using the daily cap, and only for the owner", async () => {
    const p = await parked();
    const other = await parked();
    expect(await resumePrepared(db, other.userId, p.id)).toBeNull();
    expect(await resumePrepared(db, p.userId, p.id)).toMatchObject({ status: "QUEUED", attemptCount: 1 });
    expect(await resumePrepared(db, p.userId, p.id)).toBeNull();
    expect(await getRunsUsedToday(db, p.userId)).toBe(0);
    expect(await row(p.id)).toBeDefined();
  });

  it("discard makes the answers unreadable and is owner-scoped", async () => {
    const p = await parked();
    const other = await parked();
    expect(await discardPrepared(db, other.userId, p.id)).toBe(false);
    expect(await discardPrepared(db, p.userId, p.id)).toBe(true);
    expect(await loadPrepared(db, p.userId, p.id, keyring)).toBeNull();
    expect(await status(p.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
    expect(await listPrepared(db, p.userId)).toEqual([]);
  });

  it("says when the job feed closed the posting", async () => {
    const p = await parked();
    const [source] = await db.insert(jobSources).values({ ats: "LEVER", slug: `acme-${p.id}`, label: "Acme" }).returning();
    await db.insert(jobPostings).values({ sourceId: source!.id, externalId: "1", title: "Engineer", url: "https://jobs.lever.co/a/1", urlNormalized: p.normalized });
    expect((await listPrepared(db, p.userId))[0]?.postingClosed).toBe(false);
    expect(await countPreparedForUser(db, p.userId)).toBe(1);
    await db.update(jobPostings).set({ closedAt: new Date() }).where(eq(jobPostings.sourceId, source!.id));
    expect((await listPrepared(db, p.userId))[0]?.postingClosed).toBe(true);
    // Nobody's turn any more: it leaves the badge.
    expect(await countPreparedForUser(db, p.userId)).toBe(0);
  });
});

describe("the alert", () => {
  it("is one unread row with the count, follows discards, and stays out of the job email", async () => {
    const p = await parked();
    await announcePrepared(db, p.userId);
    await announcePrepared(db, p.userId);
    const feed = await listNotifications(db, p.userId);
    expect(feed).toMatchObject({ unread: 1, items: [{ kind: "prepared", title: "1 application is waiting for you", url: "/review" }] });
    await saveFeedSettings(db, p.userId, { emailAlerts: true, autoQueue: false });
    expect(await claimDigest(db, p.userId, new Date())).toBeNull();
    await discardPrepared(db, p.userId, p.id);
    expect((await listNotifications(db, p.userId)).unread).toBe(0);
  });
});

describe("how long a form is kept open", () => {
  it("defaults to 45 seconds and accepts 30 seconds to an hour", async () => {
    const { user } = await seedApplication(db);
    expect(await getHoldSettings(db, user.id)).toEqual({ keepOpenSeconds: 45, parkAfterMinutes: 10 });
    await setKeepOpenSeconds(db, user.id, "1800");
    expect(await getHoldSettings(db, user.id)).toEqual({ keepOpenSeconds: 1800, parkAfterMinutes: 30 });
    await expect(setKeepOpenSeconds(db, user.id, 10)).rejects.toThrow();
    await expect(setKeepOpenSeconds(db, user.id, 4000)).rejects.toThrow();
  });
});

describe("the archive", () => {
  const long = () => new Date(Date.now() - 15 * 86_400_000);

  it("sets a long-untouched one aside, uncounted, and one restore brings it back", async () => {
    const p = await parked(keyring, long());
    const other = await parked();
    expect((await listPrepared(db, p.userId))[0]).toMatchObject({ archived: true, sent: false });
    expect(await countPreparedForUser(db, p.userId)).toBe(0);
    expect(await restoreArchived(db, other.userId, p.id)).toBe(false);
    expect(await restoreArchived(db, p.userId, p.id)).toBe(true);
    expect((await listPrepared(db, p.userId))[0]).toMatchObject({ archived: false });
    expect(await countPreparedForUser(db, p.userId)).toBe(1);
    expect(await status(p.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED" });
  });

  it("restarts the clock when the user looks at it, only for the owner", async () => {
    const p = await parked(keyring, long());
    const other = await parked();
    await noteUserActivity(db, other.userId, p.id);
    expect((await listPrepared(db, p.userId))[0]?.archived).toBe(true);
    await noteUserActivity(db, p.userId, p.id);
    expect((await listPrepared(db, p.userId))[0]?.archived).toBe(false);
  });

  it("never archives one with a Submit press on record", async () => {
    const p = await parked(keyring, long());
    await db.insert(submissions).values({ applicationId: p.id, userId: p.userId, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });
    expect((await listPrepared(db, p.userId))[0]).toMatchObject({ sent: true, archived: false });
    expect(await countPreparedForUser(db, p.userId)).toBe(1);
  });
});
