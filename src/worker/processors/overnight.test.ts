import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { DelayedError } from "bullmq";
import pino from "pino";
import { applications, notifications, overnightRuns, preparedApplications, pushSubscriptions, userSettings, users } from "@/db/schema";
import { transitionApplication } from "@/db/application-transitions";
import { listUnfinished } from "@/db/review-queue";
import { recoveryNote } from "@/domain/recovery";
import { countHeld, getLastSummary, getOvernightSettings, listRestarted, queueForTonight, releaseAllHeld, saveOvernightSettings } from "@/db/overnight";
import { getRunsUsedToday, setDailyRunCap } from "@/db/run-quota";
import { needsYouMessage, submittedMessage } from "@/domain/push-messages";
import { createPushSender } from "@/lib/push";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { processApplicationRun, type RunDeps } from "./application-run";
import { runOvernight, type OvernightDeps } from "./overnight";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await db.delete(users);
});

const NIGHT = new Date("2026-12-23T23:30:00-05:00");
const EVENING = new Date("2026-12-23T20:00:00-05:00");
const MORNING = new Date("2026-12-24T07:01:00-05:00");
const form = { enabled: true, start: "23:00", end: "07:00", timeZone: "America/New_York", maxPerNight: 10, source: "queued", fitThreshold: 80, parallel: 2 };

async function user(over: Partial<typeof form> = {}) {
  const seeded = await seedApplication(db);
  await saveOvernightSettings(db, seeded.user.id, { ...form, ...over });
  return seeded;
}
async function more(userId: string, profileId: string, n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [a] = await db
      .insert(applications)
      .values({ userId, candidateProfileId: profileId, jobUrl: `http://fixtures/x/${userId}/${i}`, jobUrlNormalized: `x/${userId}/${i}`, company: "Acme", role: "Engineer" })
      .returning({ id: applications.id });
    ids.push(a.id);
  }
  return ids;
}
const row = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0];

function deps(now: Date, over: Partial<OvernightDeps> = {}) {
  const enqueueRun = vi.fn(async () => {});
  return { db, log: pino({ level: "silent" }), now: () => now, enqueueRun, maxActiveRuns: 2, maxRunners: 6, mailer: null, mailFrom: "a@applyos.local", ...over };
}
const run = (id: string) => transitionApplication(db, { id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
const finish = async (id: string) => {
  await run(id);
  await transitionApplication(db, { id, from: "RUNNING", to: "SUBMITTED", actor: "WORKER" });
};

describe("queue for tonight", () => {
  it("is owner scoped and needs the mode on", async () => {
    const a = await user();
    const b = await user();
    expect(await queueForTonight(db, b.user.id, a.app.id)).toEqual({ kind: "not_found" });
    expect(await releaseAllHeld(db, b.user.id)).toEqual([]);
    expect((await row(a.app.id)).overnightHold).toBe(false);
    expect(await queueForTonight(db, a.user.id, a.app.id)).toEqual({ kind: "held", applicationId: a.app.id });
    expect([await countHeld(db, a.user.id), await countHeld(db, b.user.id)]).toEqual([1, 0]);
    await saveOvernightSettings(db, b.user.id, { ...form, enabled: false });
    expect(await queueForTonight(db, b.user.id, b.app.id)).toEqual({ kind: "overnight_off" });
    expect((await getOvernightSettings(db, a.user.id)).enabled).toBe(true);
  });

  it("retries a failed one within the daily cap, and a later retry by the user runs at once", async () => {
    const a = await user();
    await transitionApplication(db, { id: a.app.id, from: "QUEUED", to: "FAILED", actor: "USER", failureCode: "CANCELLED", failureReason: "x" });
    await setDailyRunCap(db, a.user.id, 1);
    expect((await queueForTonight(db, a.user.id, a.app.id, NIGHT)).kind).toBe("held");
    expect(await getRunsUsedToday(db, a.user.id, NIGHT)).toBe(1);
    await transitionApplication(db, { id: a.app.id, from: "QUEUED", to: "FAILED", actor: "USER", failureCode: "CANCELLED", failureReason: "x" });
    expect(await queueForTonight(db, a.user.id, a.app.id, NIGHT)).toEqual({ kind: "daily_cap", cap: 1 });
    const again = await transitionApplication(db, { id: a.app.id, from: "FAILED", to: "QUEUED", actor: "USER" });
    expect(again).toMatchObject({ overnightHold: false, overnightNight: null });
  });
});

describe("releasing", () => {
  it("does nothing outside the window", async () => {
    const a = await user();
    await queueForTonight(db, a.user.id, a.app.id);
    const d = deps(EVENING);
    expect(await runOvernight(d)).toEqual({ released: 0, summaries: 0 });
    expect(d.enqueueRun).not.toHaveBeenCalled();
  });

  it("never has more in flight than the server limit, and never passes the nightly limit", async () => {
    const a = await user({ parallel: 20, maxPerNight: 3 });
    const ids = [a.app.id, ...(await more(a.user.id, a.profile.id, 4))];
    for (const id of ids) await queueForTonight(db, a.user.id, id);
    const d = deps(NIGHT);
    expect((await runOvernight(d)).released).toBe(2); // MAX_ACTIVE_RUNS
    expect((await runOvernight(d)).released).toBe(0);
    const released = (await db.select().from(applications)).filter((r) => r.overnightNight !== null);
    for (const r of released) await finish(r.id);
    expect((await runOvernight(d)).released).toBe(1); // 3 a night
    expect((await runOvernight(d)).released).toBe(0);
    expect(d.enqueueRun).toHaveBeenCalledTimes(3);
    const [night] = await db.select().from(overnightRuns).where(eq(overnightRuns.userId, a.user.id));
    expect(night.released).toBe(3);
  });

  it("queues top matches only when asked, through the daily cap", async () => {
    const a = await user({ source: "queued_and_matches" });
    await db.delete(applications);
    const feed = await import("@/db/feed");
    const jobs = await import("@/db/jobs");
    const match = (matchId: string, fit: number, url = "https://boards.greenhouse.io/acme/jobs/1") =>
      ({ matchId, postingId: matchId, status: "NEW" as const, company: "Acme", title: "Engineer", url, fit, freshness: { at: NIGHT, fromAts: true } });
    const find = vi.spyOn(feed, "matchFreshPostings").mockResolvedValue([match("low", 79), match("li", 99, "https://www.linkedin.com/jobs/view/1"), match("good", 90)]);
    const queue = vi.spyOn(jobs, "queueJobMatches").mockResolvedValue({ queued: [], skipped: 0, capped: 1, companyCapped: 0, noProfile: false });
    expect((await runOvernight(deps(NIGHT))).released).toBe(0);
    expect(queue.mock.calls.map((c) => c[2])).toEqual([["good"]]);
    const [night] = await db.select().from(overnightRuns).where(eq(overnightRuns.userId, a.user.id));
    expect(night.released).toBe(0); // the place was given back

    const [id] = await more(a.user.id, a.profile.id, 1);
    queue.mockResolvedValue({ queued: [{ applicationId: id, attemptCount: 0, created: true }], skipped: 0, capped: 0, companyCapped: 0, noProfile: false });
    expect((await runOvernight(deps(NIGHT))).released).toBe(1);
    expect(await row(id)).toMatchObject({ overnightHold: true, overnightNight: "2026-12-23" });
    find.mockRestore();
    queue.mockRestore();
  });
});

describe("the claim", () => {
  const runDeps = (now: Date): RunDeps => ({ db, now: () => now, log: pino({ level: "silent" }) }) as unknown as RunDeps;
  const claim = async (id: string, now: Date) => {
    const moveToDelayed = vi.fn(async () => {});
    const result = processApplicationRun({ data: { applicationId: id, attempt: 0 }, moveToDelayed } as never, "tok", runDeps(now));
    await expect(result).rejects.toBeInstanceOf(DelayedError);
    expect(moveToDelayed).toHaveBeenCalled();
    expect((await row(id)).status).toBe("QUEUED");
  };

  it("delays a held run that is outside the window or not released for tonight", async () => {
    const a = await user();
    await queueForTonight(db, a.user.id, a.app.id);
    await claim(a.app.id, NIGHT); // not released
    await runOvernight(deps(NIGHT));
    await claim(a.app.id, MORNING); // released, but the window is over
    await claim(a.app.id, new Date("2026-12-24T23:30:00-05:00")); // released for last night only
  });
});

describe("morning summary", () => {
  it("counts once, notifies once, pushes and emails when opted in", async () => {
    const a = await user({ parallel: 20, maxPerNight: 10 });
    const ids = [a.app.id, ...(await more(a.user.id, a.profile.id, 3))];
    for (const id of ids) await queueForTonight(db, a.user.id, id);
    await db.update(userSettings).set({ feedEmailAlerts: true }).where(eq(userSettings.userId, a.user.id));
    await runOvernight(deps(NIGHT, { maxActiveRuns: 10, maxRunners: 10 }));
    const [sent, parked, waiting, broken] = ids as [string, string, string, string];
    await finish(sent);
    await run(parked);
    await transitionApplication(db, { id: parked, from: "RUNNING", to: "FAILED", actor: "WORKER", failureCode: "PREPARED", failureReason: "x" });
    await db.insert(preparedApplications).values({ applicationId: parked, userId: a.user.id, attempt: 0, reason: "FINAL_REVIEW", needs: [], notes: [], humanTouched: false, autoEligible: false });
    await run(waiting);
    await transitionApplication(db, { id: waiting, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "CAPTCHA" });
    await run(broken);
    await transitionApplication(db, { id: broken, from: "RUNNING", to: "FAILED", actor: "WORKER", failureCode: "AUTOMATION_ERROR", failureReason: "x" });

    const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
    const send = vi.fn(async () => {});
    const d = deps(MORNING, { push, mailer: { send } as never });
    expect((await runOvernight(d)).summaries).toBe(1);
    expect((await runOvernight(d)).summaries).toBe(0);
    const text = "Overnight: 1 submitted, 1 to check, 1 needs a sign-in or check, 1 didn't finish";
    // Named on Review, never in the notification.
    expect((await listUnfinished(db, a.user.id, MORNING)).map((u) => u.id)).toEqual([broken]);
    expect(await getLastSummary(db, a.user.id)).toMatchObject({ night: "2026-12-23", filled: 2, submitted: 1, needsYou: 2, prepared: 1, failed: 1 });
    const notes = await db.select().from(notifications).where(and(eq(notifications.userId, a.user.id), eq(notifications.kind, "overnight")));
    expect(notes.map((n) => n.title)).toEqual([text]);
    expect(push).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ to: a.user.email, subject: text }));
    const b = await user();
    expect(await getLastSummary(db, b.user.id)).toBeNull();
  });

  it("names a run that crashed and started again", async () => {
    const a = await user();
    const b = await user();
    await queueForTonight(db, a.user.id, a.app.id);
    await runOvernight(deps(NIGHT));
    await run(a.app.id);
    await transitionApplication(db, { id: a.app.id, from: "RUNNING", to: "FAILED", actor: "SYSTEM", failureCode: "RUNNER_LOST", failureReason: "x" });
    await transitionApplication(db, { id: a.app.id, from: "FAILED", to: "QUEUED", actor: "SYSTEM", message: recoveryNote(1) });
    expect(await listRestarted(db, a.user.id, "2026-12-23")).toMatchObject([{ id: a.app.id, status: "QUEUED", times: 1 }]);
    expect(await listRestarted(db, b.user.id, "2026-12-23")).toEqual([]);
  });

  it("waits a while for runs still going, and says nothing about an empty night", async () => {
    const a = await user();
    await queueForTonight(db, a.user.id, a.app.id);
    await runOvernight(deps(NIGHT));
    await run(a.app.id);
    await user(); // on, with nothing to do
    await runOvernight(deps(NIGHT));
    const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
    expect((await runOvernight(deps(MORNING, { push }))).summaries).toBe(0);
    expect((await runOvernight(deps(new Date("2026-12-24T07:30:00-05:00"), { push }))).summaries).toBe(1);
    expect(push).toHaveBeenCalledOnce();
    expect((await db.select().from(overnightRuns)).every((r) => r.summarizedAt !== null)).toBe(true);
  });
});

describe("quiet hours", () => {
  const vapid = { publicKey: "p", privateKey: "k", subject: "mailto:a@b.co" };
  const ref = { applicationId: "1", company: "Acme", role: "Engineer" };

  it("holds back everything but confirmed submissions during the window", async () => {
    const a = await user();
    await db.insert(pushSubscriptions).values({ userId: a.user.id, endpoint: "https://web.push.apple.com/abc", p256dh: "p", auth: "a" });
    const transport = vi.fn(async () => {});
    const sender = (now: Date) => createPushSender({ db, vapid, log: { warn: () => {} }, transport, now: () => now });
    expect((await sender(NIGHT)(a.user.id, needsYouMessage(ref))).sent).toBe(0);
    expect((await sender(NIGHT)(a.user.id, submittedMessage(ref))).sent).toBe(1);
    expect((await sender(EVENING)(a.user.id, needsYouMessage(ref))).sent).toBe(1);
    await saveOvernightSettings(db, a.user.id, { ...form, enabled: false });
    expect((await sender(NIGHT)(a.user.id, needsYouMessage(ref))).sent).toBe(1);
  });
});
