/** "Never wait, never lose" through the run processor (PGlite, real Redis). */
import { spawn, type ChildProcess } from "node:child_process";
import { DelayedError } from "bullmq";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveConsentGrant, takeConsentGrant } from "@/db/consent-grants";
import { savePreparedConsent, savePreparedFix } from "@/db/inline-fix";
import { saveLearnedAnswers } from "@/db/learned-answers";
import { listPrepared, loadPrepared } from "@/db/prepared";
import { getRunReport } from "@/db/run-reports";
import { getRunsUsedToday } from "@/db/run-quota";
import { maybeReturn, sweepReturns } from "@/db/returns";
import { applicationEvents, applications, jobPostings, jobSources, submissions, users } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import type { RecheckField } from "@/domain/fill-recheck";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { viewerKey } from "@/lib/redis";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { sendRunSignal } from "@/queue/enqueue";
import type { FillerContext, FormFiller, StepResult } from "../automation/types";
import type { DockerClient } from "../docker/client";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";
import { recoverLostRuns } from "./recover-startup";

const PORT = 7950 + Math.floor(Math.random() * 400);
let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;

beforeAll(async () => {
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null, retryStrategy: () => 100 });
  await redis.ping();
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => {
  redis.disconnect();
  redisProc.kill("SIGTERM");
  await ctx.close();
});
beforeEach(async () => {
  await db.delete(users);
});

const keyring = { current: parseEeoKey("b".repeat(64)), previous: [] };
const docker: DockerClient = {
  createAndStart: async () => "cid-1",
  waitHealthy: async () => {},
  inspectRunner: async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" }),
  runnerAddress: async () => "172.30.0.5",
  stopAndRemove: async () => {},
  forceRemove: async () => {},
  listManaged: async () => [],
};
const WORDING = "I agree to the candidate privacy notice";
const city: RecheckField = { label: "City", kind: "text", required: true, filled: true, eeo: false, value: "Raleigh" };

/**
 * A two-page form. Page 1 asks `first`, page 2 asks `second`; an answer is replayed from the prepared application or
 * taken from a learned answer. `consent` adds a lone consent box to page 1.
 */
function form(o: { consent?: boolean; second?: boolean; reject?: boolean; wording?: string; hang?: boolean } = {}) {
  const ticked: string[] = [];
  const filler: FormFiller = {
    matches: () => true,
    recheck: async () => [city],
    async *run(c: FillerContext): AsyncGenerator<StepResult> {
      c.report?.(reportEntry({ label: "City", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Raleigh" }));
      if (o.hang) await new Promise<never>((_, no) => c.signal.addEventListener("abort", () => no(new Error("gone"))));
      for (const label of ["First", ...(o.second ? ["Second"] : [])]) {
        const q = { label, kind: "text" as const };
        const hit = o.reject ? undefined : (c.prepared?.(q) ?? undefined);
        const learned = o.reject ? undefined : c.learned?.answers.find((a) => a.labelKey === label.toLowerCase());
        const value = hit?.value ?? learned?.values[0];
        c.report?.(reportEntry({
          label, kind: "text", required: true,
          ...(value !== undefined ? { outcome: "FILLED" as const, source: "past_answer" as const, value } : { outcome: "NEEDS_YOU" as const, source: "none" as const }),
        }));
        let consented = true;
        if (label === "First" && o.consent) {
          const wording = o.wording ?? WORDING;
          consented = false;
          c.report?.(reportEntry({ label: wording, kind: "checkbox", required: true, outcome: "NEEDS_YOU", source: "none" }));
        }
        if (value === undefined || !consented) {
          yield {
            kind: "NEEDS_HUMAN", reason: "UNKNOWN_FIELD", isResolved: async () => false,
            fillField: async (r) => {
              if (r.consent) ticked.push(r.consent);
              return true;
            },
          };
        }
      }
      yield { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: async () => false };
    },
  };
  return { filler, ticked };
}

function deps(filler: FormFiller, over: Partial<RunDeps> = {}, env: Record<string, string> = {}): RunDeps {
  return {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker,
    env: loadWorkerEnv({
      DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
      HUMAN_WAIT_TIMEOUT_MS: "20000", RUN_TIMEOUT_MS: "60000", MAX_ACTIVE_RUNS: "1", MAX_RUNNERS: "1", ...env,
    } as never),
    seccompProfileJson: "{}", filler, loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => ({ url: () => "http://x", evaluate: async () => false, locator: () => ({ count: async () => 0 }) }) as never, close: async () => {} }),
    // 45 "seconds" = 90 ms; the 10 "minutes" presence may hold = 1.2 s.
    log: pino({ level: "silent" }), active: new Map(), eeoKeyring: () => keyring, recheckIntervalMs: 50, holdSecondMs: 2, ...over,
  };
}
const job = (id: string, attempt: number) => ({ data: { applicationId: id, attempt }, moveToDelayed: vi.fn(async () => {}), updateData: vi.fn(async () => {}) });
const run = (id: string, d: RunDeps, attempt = 0) => processApplicationRun(job(id, attempt) as never, "t", d);
const row = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
const events = async (id: string) => db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, id));
const answer = (userId: string, id: string, label: string, value = "Teal") => savePreparedFix(db, userId, id, { label, values: [value], at: new Date().toISOString() }, keyring);
const back = (userId: string, id: string) => maybeReturn(db, userId, id, keyring);
async function parked(o: Parameters<typeof form>[0] = {}) {
  const seeded = await seedApplication(db);
  await run(seeded.app.id, deps(form(o).filler));
  expect(await row(seeded.app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", containerId: null });
  return seeded;
}
const timed = async (p: Promise<unknown>) => {
  const from = Date.now();
  await p;
  return Date.now() - from;
};

describe("never wait", () => {
  it("saves the place soon after the handoff, and the single runner takes the next job", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    await expect(run(b.app.id, deps(form().filler, { filler: form().filler }))).resolves.toBeUndefined();
    expect(await timed(run(a.app.id, deps(form().filler)))).toBeLessThan(8000);
    expect(await row(a.app.id)).toMatchObject({ failureCode: "PREPARED" });
  });

  it("keeps the browser while someone is there, and longer for a run they are waiting on", async () => {
    const a = await seedApplication(db);
    await redis.set(viewerKey(a.app.id), String(Date.now() + 60_000), "EX", 60);
    expect(await timed(run(a.app.id, deps(form().filler, { holdSecondMs: 4 })))).toBeGreaterThanOrEqual(2300);
    const fast = await seedApplication(db, { fastLane: true });
    expect(await timed(run(fast.app.id, deps(form().filler, { holdSecondMs: 8 })))).toBeGreaterThanOrEqual(1400);
  });

  it("never parks with a Submit press on record", async () => {
    const a = await seedApplication(db);
    await db.insert(submissions).values({ userId: a.user.id, applicationId: a.app.id, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });
    expect(await timed(run(a.app.id, deps(form().filler, {}, { HUMAN_WAIT_TIMEOUT_MS: "1500" })))).toBeGreaterThanOrEqual(1500);
    expect((await row(a.app.id)).failureCode).toBe("SUBMIT_UNKNOWN");
  });
});

describe("comes back by itself", () => {
  it("returns on the answer, once however many tabs ask, without charging the daily cap, and goes to the next page", async () => {
    const a = await parked({ second: true });
    expect(await back(a.user.id, a.app.id)).toBeNull();
    const used = await getRunsUsedToday(db, a.user.id);
    await answer(a.user.id, a.app.id, "First");
    const both = await Promise.all([back(a.user.id, a.app.id), back(a.user.id, a.app.id)]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await row(a.app.id)).toMatchObject({ status: "QUEUED", attemptCount: 1, autoReturn: true });
    expect((await row(a.app.id)).returnUrgentUntil).not.toBeNull();
    expect(await getRunsUsedToday(db, a.user.id)).toEqual(used);

    await run(a.app.id, deps(form({ second: true }).filler), 1);
    expect(await listPrepared(db, a.user.id)).toMatchObject([{ needs: ["Second"] }]);
    await answer(a.user.id, a.app.id, "Second", "Blue");
    expect(await sweepReturns(db, keyring)).toEqual([{ applicationId: a.app.id, attemptCount: 2 }]);
    const push = vi.fn<NonNullable<RunDeps["push"]>>(async () => ({ sent: 1, removed: 0, failed: 0 }));
    await run(a.app.id, deps(form({ second: true }).filler, { push }), 2);
    expect(await listPrepared(db, a.user.id)).toMatchObject([{ reason: "FINAL_REVIEW", needs: [] }]);
    expect(push.mock.calls.map(([, m]) => m.url)).toEqual([`/applications/${a.app.id}/ready`]);
    expect(await sweepReturns(db, keyring)).toEqual([]);
  });

  it("returns for a saved answer given anywhere, and for one given while the run was closing", async () => {
    const a = await parked();
    await saveLearnedAnswers(db, a.user.id, a.app.id, [{ label: "First", labelKey: "first", kind: "text", values: ["Teal"] }]);
    expect(await sweepReturns(db, keyring)).toHaveLength(1);

    const b = await seedApplication(db);
    const d = deps(form().filler, { holdSecondMs: 20 });
    const j = job(b.app.id, 0);
    const running = processApplicationRun(j as never, "t", d).catch((e: unknown) => e);
    await vi.waitFor(async () => expect((await row(b.app.id)).status).toBe("AWAITING_HUMAN"), { timeout: 5000 });
    // Cut off from the run: the run is parked before it could read this.
    await sendRunSignal(redis, b.app.id, { kind: "FILL_FIELD", label: "First", fieldKind: "text", values: ["Teal"], attempt: 0, actor: "USER", userId: b.user.id, at: new Date().toISOString() });
    await running;
    expect((await loadPrepared(db, b.user.id, b.app.id, keyring))?.answers.some((x) => x.labelKey === "first")).toBe(true);
  });

  it("stops when the site will not take the answer, and says why", async () => {
    const a = await parked();
    await answer(a.user.id, a.app.id, "First");
    expect(await back(a.user.id, a.app.id)).not.toBeNull();
    await run(a.app.id, deps(form({ reject: true }).filler), 1);
    expect((await listPrepared(db, a.user.id))[0]?.notes.join(" ")).toContain("did not accept your answer for “First”");
    await answer(a.user.id, a.app.id, "First", "Other");
    expect(await back(a.user.id, a.app.id)).toBeNull();
  });

  it("stays put with a Submit on record, a closed posting, after four returns, or once discarded", async () => {
    const pressed = await parked();
    await answer(pressed.user.id, pressed.app.id, "First");
    await db.insert(submissions).values({ userId: pressed.user.id, applicationId: pressed.app.id, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });
    expect(await back(pressed.user.id, pressed.app.id)).toBeNull();

    const closed = await parked();
    await answer(closed.user.id, closed.app.id, "First");
    const [source] = await db.insert(jobSources).values({ ats: "LEVER", slug: "acme", label: "Acme" }).returning();
    await db.insert(jobPostings).values({ sourceId: source!.id, externalId: "1", title: "Engineer", url: closed.app.jobUrl, urlNormalized: closed.app.jobUrlNormalized, closedAt: new Date() });
    expect(await back(closed.user.id, closed.app.id)).toBeNull();

    const often = await parked();
    await answer(often.user.id, often.app.id, "First");
    for (let i = 0; i < 4; i++) {
      await db.insert(applicationEvents).values({ applicationId: often.app.id, fromStatus: "FAILED", toStatus: "QUEUED", actor: "SYSTEM", metadata: { autoReturn: true } });
    }
    expect(await back(often.user.id, often.app.id)).toBeNull();

    const gone = await parked();
    await answer(gone.user.id, gone.app.id, "First");
    await db.update(applications).set({ failureCode: "CANCELLED" }).where(eq(applications.id, gone.app.id));
    expect(await back(gone.user.id, gone.app.id)).toBeNull();
    expect(await back(gone.user.id, pressed.app.id)).toBeNull();

    const shelved = await parked();
    await answer(shelved.user.id, shelved.app.id, "First");
    const long = new Date(Date.now() - 15 * 86_400_000);
    await db.update(applications).set({ failedAt: long, userActiveAt: long }).where(eq(applications.id, shelved.app.id));
    expect(await back(shelved.user.id, shelved.app.id)).toBeNull();
  });
});

describe("consent with the browser closed", () => {
  const agree = async (userId: string, id: string, wording = WORDING) =>
    savePreparedConsent(db, userId, id, { label: WORDING, wording, at: new Date().toISOString() }, keyring);

  it("ticks the box once, on the very next run, then forgets it", async () => {
    const a = await parked({ consent: true });
    expect(await agree(a.user.id, a.app.id, "I agree to something else")).toMatchObject({ ok: false });
    await answer(a.user.id, a.app.id, "First");
    expect(await back(a.user.id, a.app.id)).toBeNull();
    expect(await agree(a.user.id, a.app.id)).toMatchObject({ ok: true });
    expect(await back(a.user.id, a.app.id)).not.toBeNull();
    const next = form({ consent: true });
    await run(a.app.id, deps(next.filler), 1);
    expect(next.ticked).toEqual([WORDING]);
    expect(await takeConsentGrant(db, a.user.id, a.app.id, 1, keyring)).toBeNull();
    expect(await listPrepared(db, a.user.id)).toMatchObject([{ reason: "FINAL_REVIEW" }]);
  });

  it("is refused when the wording changed", async () => {
    const a = await parked({ consent: true });
    await answer(a.user.id, a.app.id, "First");
    await agree(a.user.id, a.app.id);
    await back(a.user.id, a.app.id);
    const changed = form({ consent: true, wording: `${WORDING} and to marketing` });
    await run(a.app.id, deps(changed.filler), 1);
    expect(changed.ticked).toEqual([]);
    expect(await takeConsentGrant(db, a.user.id, a.app.id, 1, keyring)).toBeNull();
  });

  it("is bound to the user, the application, the next attempt and 24 hours", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    const text = { label: WORDING, wording: WORDING };
    const save = (at = new Date()) => saveConsentGrant(db, a.user.id, a.app.id, 1, text, keyring, at);
    await save();
    expect(await takeConsentGrant(db, b.user.id, a.app.id, 1, keyring)).toBeNull();
    expect(await takeConsentGrant(db, a.user.id, a.app.id, 1, keyring)).toEqual(text);
    await save();
    expect(await takeConsentGrant(db, a.user.id, a.app.id, 2, keyring)).toBeNull();
    await save(new Date(Date.now() - 25 * 3_600_000));
    expect(await takeConsentGrant(db, a.user.id, a.app.id, 1, keyring)).toBeNull();
  });
});

describe("never lose", () => {
  it("has the answers on disk while the run is still going, and starts again from them after a kill -9", async () => {
    const a = await seedApplication(db);
    const d = deps(form({ hang: true }).filler);
    const running = run(a.app.id, d).catch((e: unknown) => e);
    await vi.waitFor(async () => expect((await loadPrepared(db, a.user.id, a.app.id, keyring))?.answers.length).toBeGreaterThan(0), { timeout: 8000 });
    expect((await row(a.app.id)).status).toBe("RUNNING");
    expect((await getRunReport(db, a.user.id, a.app.id, keyring))?.readable).toBe(true);
    // Another worker finds the run with no container (the first one is treated as dead).
    const enqueue = vi.fn(async () => {});
    await recoverLostRuns({ db, redis, docker, workerHostId: "h", enqueue, log: pino({ level: "silent" }) });
    expect(enqueue).toHaveBeenCalledWith(a.app.id, 1, 15_000);
    expect(await loadPrepared(db, a.user.id, a.app.id, keyring)).toMatchObject({ checkpoint: true, answers: [{ labelKey: "city" }] });
    d.active.get(a.app.id)?.abort();
    await running;
  });

  it("a crash after Submit was pressed never starts again", async () => {
    const a = await seedApplication(db);
    const d = deps(form({ hang: true }).filler);
    const running = run(a.app.id, d).catch((e: unknown) => e);
    await vi.waitFor(async () => expect((await row(a.app.id)).status).toBe("RUNNING"), { timeout: 8000 });
    await db.insert(submissions).values({ userId: a.user.id, applicationId: a.app.id, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });
    const enqueue = vi.fn(async () => {});
    await recoverLostRuns({ db, redis, docker, workerHostId: "h", enqueue, log: pino({ level: "silent" }) });
    expect(enqueue).not.toHaveBeenCalled();
    expect((await row(a.app.id)).failureCode).toBe("SUBMIT_UNKNOWN");
    d.active.get(a.app.id)?.abort();
    await running;
    expect((await row(a.app.id)).failureCode).toBe("SUBMIT_UNKNOWN");
  });

  it("an automation error restarts twice with a growing delay, then keeps everything", async () => {
    const a = await seedApplication(db);
    const broken: FormFiller = {
      matches: () => true,
      async *run(c: FillerContext): AsyncGenerator<StepResult> {
        c.report?.(reportEntry({ label: "City", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Raleigh" }));
        throw new Error("selector exploded");
      },
    };
    const delays: number[] = [];
    for (const attempt of [0, 1]) {
      const j = job(a.app.id, attempt);
      const from = Date.now();
      await expect(processApplicationRun(j as never, "t", deps(broken))).rejects.toBeInstanceOf(DelayedError);
      delays.push(Math.round((((j.moveToDelayed.mock.calls[0] as unknown as number[])[0] ?? 0) - from) / 1000));
    }
    expect(delays[0]).toBeGreaterThanOrEqual(15);
    expect(delays[1]).toBeGreaterThanOrEqual(120);
    await run(a.app.id, deps(broken), 2);
    expect(await row(a.app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED" });
    expect((await loadPrepared(db, a.user.id, a.app.id, keyring))?.answers).toHaveLength(1);
    expect((await events(a.app.id)).filter((e) => (e.metadata as Record<string, unknown>).recovery === "AUTOMATION_ERROR")).toHaveLength(2);
    expect(await db.select().from(applications).where(and(eq(applications.id, a.app.id), eq(applications.failureCode, "AUTOMATION_ERROR")))).toEqual([]);
  });
});
