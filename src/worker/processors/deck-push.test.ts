import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadDeck } from "@/db/question-deck";
import { saveRunReport } from "@/db/run-reports";
import { recordSiteOutcome } from "@/db/site-readiness";
import { finishXray, requestXray } from "@/db/xray";
import { applications } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";
import { deckSentKey, pushDeck, runDeckSweep, type OnceStore } from "./deck-push";

const keyring = { current: parseEeoKey("d".repeat(64)), previous: [] };
let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

function store() {
  const data = new Map<string, string>();
  const redis: OnceStore = {
    set: async (k, v, _m, _s, nx) => (nx && data.has(k) ? null : (data.set(k, v), "OK")),
    get: async (k) => data.get(k) ?? null,
    del: async (k) => data.delete(k),
  };
  return { data, redis };
}

async function stopped(label: string, userId?: string, profileId?: string, n = 1) {
  const s = await seedApplication(t.db, {
    ...(userId ? { userId, candidateProfileId: profileId! } : {}),
    jobUrl: `http://fixtures/push/${label}${n}`, jobUrlNormalized: `push/${label}${n}/${userId ?? ""}`,
    status: "AWAITING_HUMAN", humanActionReason: "UNKNOWN_FIELD", startedAt: new Date(), awaitingHumanSince: new Date(),
  });
  const owner = userId ?? s.user.id;
  const entry = reportEntry({ label, kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" });
  await saveRunReport(t.db, { userId: owner, applicationId: s.app.id, attempt: 0, entries: [entry] }, keyring);
  return { userId: owner, profileId: profileId ?? s.profile.id, id: s.app.id };
}

describe("the deck push", () => {
  it("speaks once an hour, only for new questions", async () => {
    const { redis, data } = store();
    const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
    const a = await stopped("Preferred team");
    const d = { db: t.db, redis, push, keyring, userId: a.userId };
    expect(await pushDeck({ ...d, applicationId: a.id })).toBe(true);
    expect(push).toHaveBeenLastCalledWith(a.userId, { title: "ApplyOS", body: "1 question would finish 1 job", url: "/review/questions" });
    // The same question again: covered, silent.
    expect(await pushDeck({ ...d, applicationId: a.id })).toBe(true);
    // A new one within the hour waits.
    await stopped("Favourite editor", a.userId, a.profileId, 2);
    await pushDeck(d);
    expect(push).toHaveBeenCalledTimes(1);
    data.delete(deckSentKey(a.userId));
    await pushDeck(d);
    expect(push).toHaveBeenLastCalledWith(a.userId, { title: "ApplyOS", body: "2 questions would finish 2 jobs", url: "/review/questions" });
  });

  it("does not speak for a sign-in, and tries again when nothing went out", async () => {
    const { redis } = store();
    const push = vi.fn(async () => ({ sent: 0, removed: 0, failed: 0, skipped: "disabled" as const }));
    const a = await stopped("Shift");
    const d = { db: t.db, redis, push, keyring, userId: a.userId, applicationId: a.id };
    await pushDeck(d);
    await pushDeck(d);
    expect(push).toHaveBeenCalledTimes(2);

    await t.db.update(applications).set({ humanActionReason: "CAPTCHA" }).where(eq(applications.id, a.id));
    await saveRunReport(t.db, { userId: a.userId, applicationId: a.id, attempt: 0, entries: [] }, keyring);
    expect(await pushDeck(d)).toBe(false);
    expect(push).toHaveBeenCalledTimes(2);
  });

  it("sweeps by day only, once an hour", async () => {
    const { redis } = store();
    const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
    await runDeckSweep({ db: t.db, redis, push, keyring, now: new Date("2026-06-01T08:00:00Z") });
    expect(push).not.toHaveBeenCalled();
    const day = store();
    await runDeckSweep({ db: t.db, redis: day.redis, push, keyring, now: new Date("2026-06-01T18:00:00Z") });
    const first = push.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    await runDeckSweep({ db: t.db, redis: day.redis, push, keyring, now: new Date("2026-06-01T18:10:00Z") });
    expect(push).toHaveBeenCalledTimes(first);
  });
});

describe("a job held as not ready", () => {
  it("is asked about nowhere: no card, no count, no push", async () => {
    const url = "https://careers.held.example.com/jobs/1";
    const s = await seedApplication(t.db, { jobUrl: url, jobUrlNormalized: url });
    await requestXray(t.db, s.user.id, s.app.id);
    const question = { label: "Preferred team", kind: "text" as const, required: true, page: null, seen: "now" as const, options: [] };
    await finishXray(t.db, s.user.id, s.app.id, { state: "DONE", code: null, coverage: "complete", aiOn: false, questions: [question] });
    expect((await loadDeck(t.db, s.user.id, keyring)).deck.questions).toBe(1);

    for (const n of [2, 3]) {
      const past = `https://careers.held.example.com/jobs/${n}`;
      const [app] = await t.db
        .insert(applications)
        .values({ userId: s.user.id, candidateProfileId: s.profile.id, jobUrl: past, jobUrlNormalized: past, company: "Acme", role: "Engineer", status: "FAILED", failureCode: "AUTOMATION_ERROR", failureReason: "x", failedAt: new Date(), attemptCount: 1 })
        .returning();
      await recordSiteOutcome(t.db, { userId: s.user.id, applicationId: app!.id, attempt: 1, url: past, outcome: "COULD_NOT", code: "NO_FORM" });
    }
    const { deck } = await loadDeck(t.db, s.user.id, keyring);
    expect([deck.cards.length, deck.questions, deck.waitingJobs]).toEqual([0, 0, 0]);
    const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
    expect(await pushDeck({ db: t.db, redis: store().redis, push, keyring, userId: s.user.id })).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
