import { spawn, type ChildProcess } from "node:child_process";
import { DelayedError } from "bullmq";
import { eq, inArray } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listLearnedAnswers } from "@/db/learned-answers";
import { applications, batchCanaries, formXrays, learnedAnswers } from "@/db/schema";
import { getXray, loadXrayViews, releaseXray, saveXraySettings } from "@/db/xray";
import { loadAskBoard, saveAskAnswer } from "@/db/xray-ask";
import { heldGroups, liftHold, recordCanaryResult, takeCanaryTurn, xrayWaitingIds } from "@/db/xray-batch";
import type { XrayQuestion } from "@/domain/xray";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { DockerClient, ManagedContainer } from "../docker/client";
import type { FormFiller, StepResult } from "../automation/types";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "../processors/application-run";
import { decideReconcile } from "../processors/reconcile";
import { xrayHold } from "./gate";
import type { LookResult } from "./look";
import { processXrayLook, removeLeftoverLooks, sweepXrays, type XrayDeps } from "./processor";
import { failureClass } from "./failure";
import { createLookTurns } from "@/domain/look-turns";
import { formatLogLine } from "@/lib/diagnostics-bundle";

const PORT = 6800 + Math.floor(Math.random() * 400);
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
  await db.delete(formXrays);
  await db.delete(batchCanaries);
  await db.update(applications).set({ status: "FAILED", failureCode: "CANCELLED", failureReason: "test", containerId: null, runnerHost: null, vncWsPort: null }).where(inArray(applications.status, ["QUEUED", "RUNNING", "AWAITING_HUMAN"]));
  await redis.flushall();
});

const env = loadWorkerEnv({
  DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32), MAX_RUNNERS: "1", MAX_ACTIVE_RUNS: "1",
} as never);

const question = (label: string): XrayQuestion => ({ label, kind: "text", options: [], required: true, page: 1, seen: "now" });
const found = (...labels: string[]): LookResult => ({ coverage: "complete", code: null, questions: labels.map(question) });
const SHIFT = "Which shift can you cover?";

function makeDocker(over: Partial<DockerClient> = {}) {
  return {
    createAndStart: vi.fn(async () => "look-cid"), waitHealthy: vi.fn(async () => {}),
    inspectRunner: vi.fn(async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" })),
    runnerAddress: vi.fn(async () => "172.30.0.5"), stopAndRemove: vi.fn(async () => {}), forceRemove: vi.fn(async () => {}),
    listManaged: vi.fn(async () => [] as ManagedContainer[]), ...over,
  } satisfies DockerClient;
}

function deps(over: Partial<XrayDeps> = {}) {
  const close = vi.fn(async () => {});
  const push = vi.fn(async () => ({}) as never);
  const wakeRun = vi.fn(async () => {});
  const d: XrayDeps = {
    db, redis, docker: makeDocker(), env, seccompProfileJson: "{}", connectBrowser: async () => ({ page: async () => ({}) as never, close }),
    aiOn: false, keyring: null, dailyLimit: 40, log: pino({ level: "silent" }), push, wakeRun, draining: () => false,
    shutdown: new AbortController().signal, look: vi.fn(async () => found(SHIFT)), watchMs: 20, ...over,
  };
  return { d, close, push, wakeRun };
}

const lever = (n: number) => ({ jobUrl: `https://jobs.lever.co/acme/${n}-${Math.random()}`, jobUrlNormalized: `jobs.lever.co/acme/${n}-${Math.random()}` });
async function queued(n = 1, over: Record<string, unknown> = {}) {
  const seeded = await seedApplication(db, { ...lever(n), ...over });
  await db.insert(formXrays).values({ applicationId: seeded.app.id, userId: seeded.user.id });
  return seeded;
}
const job = (id: string) => ({ data: { applicationId: id }, moveToDelayed: vi.fn(async () => {}) });

describe("look-only job", () => {
  it("stores wording only, asks once, and removes the runner", async () => {
    const { app, user } = await queued();
    const lines: string[] = [];
    const { d, close, push, wakeRun } = deps({ log: pino({ level: "trace" }, { write: (line: string) => void lines.push(line) }) });
    await processXrayLook(job(app.id), "t", d);
    const row = (await getXray(db, user.id, app.id))!;
    expect(row).toMatchObject({ state: "DONE", coverage: "complete", releasedAt: null });
    expect(Object.keys(row.questions[0]!).sort()).toEqual(["kind", "label", "options", "page", "required", "seen"]);
    expect(close).toHaveBeenCalled();
    expect(d.docker.stopAndRemove).toHaveBeenCalledWith("look-cid");
    expect(wakeRun).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(user.id, { title: "ApplyOS", body: "Answer 1 question to unblock 1 job", url: "/review/xray" });
    const spec = vi.mocked(d.docker.createAndStart).mock.calls[0] as unknown as [{ name: string; Labels: Record<string, string> }];
    expect(spec[0].name).toBe(`applyos-look-${app.id}`);
    expect(spec[0].Labels["applyos.app_id"]).toBeUndefined();
    // Logs carry codes and counts, never wording.
    expect(lines.join("")).toContain("xray.read");
    expect(lines.join("")).not.toContain(SHIFT);
  });

  it("releases and wakes the run at once when nothing is unanswered", async () => {
    const { app, user } = await queued();
    const { d, wakeRun, push } = deps({ look: async () => found("First name") });
    await processXrayLook(job(app.id), "t", d);
    expect((await getXray(db, user.id, app.id))!.releasedAt).not.toBeNull();
    expect(wakeRun).toHaveBeenCalledWith(app.id, 0);
    expect(push).not.toHaveBeenCalled();
  });

  it("waits behind a ready run and a full machine, without using a visit", async () => {
    const { app, user } = await queued();
    const other = await seedApplication(db, lever(2));
    const { d } = deps();
    const j = job(app.id);
    await expect(processXrayLook(j, "t", d)).rejects.toBeInstanceOf(DelayedError);
    expect(j.moveToDelayed).toHaveBeenCalled();
    await db.update(applications).set({ status: "RUNNING", startedAt: new Date() }).where(eq(applications.id, other.app.id));
    await expect(processXrayLook(job(app.id), "t", d)).rejects.toBeInstanceOf(DelayedError);
    expect(d.docker.createAndStart).not.toHaveBeenCalled();
    for (const key of await redis.keys("applyos:xray:day:*")) expect(await redis.get(key)).toBe("0");
    expect((await getXray(db, user.id, app.id))!.state).toBe("QUEUED");
    await db.update(applications).set({ status: "FAILED", failureCode: "CANCELLED", failureReason: "test" }).where(eq(applications.id, other.app.id));
  });

  it("says why it is waiting once a minute, in lines the support copy keeps", async () => {
    const { app } = await queued();
    await seedApplication(db, lever(2));
    const lines: string[] = [];
    const { d } = deps({ log: pino({ level: "info" }, { write: (line: string) => void lines.push(line) }) });
    for (let i = 0; i < 3; i++) await expect(processXrayLook(job(app.id), "t", d)).rejects.toBeInstanceOf(DelayedError);
    expect(lines).toHaveLength(1);
    expect(formatLogLine(lines[0]!, app.id)).toMatch(/xray\.wait reason=run_ahead waitedMs=\d+$/);
    // A long wait is a number of milliseconds, not something to hide.
    const long = JSON.stringify({ level: 30, time: Date.now(), applicationId: app.id, reason: "no_slot", waitedMs: 1_754_321, msg: "xray.wait" });
    expect(formatLogLine(long, app.id)).toContain("waitedMs=1754321");
  });

  it("says drain when the worker is restarting, and keeps read and failure lines", async () => {
    const { app } = await queued();
    const lines: string[] = [];
    const { d } = deps({ draining: () => true, log: pino({ level: "info" }, { write: (line: string) => void lines.push(line) }) });
    await expect(processXrayLook(job(app.id), "t", d)).rejects.toBeInstanceOf(DelayedError);
    expect(lines.join("")).toContain('"reason":"drain"');
    const line = (fields: object) => formatLogLine(JSON.stringify({ level: 30, applicationId: app.id, ...fields }), app.id);
    expect(line({ coverage: "not_readable", code: "PRIVACY_NOTICE", questions: 0, msg: "xray.read" })).toBe("INFO xray.read code=PRIVACY_NOTICE coverage=not_readable questions=0");
    expect(line({ stage: "open", code: "TIMEOUT", errName: "Error", msg: "xray.visit_failed" })).toContain("xray.visit_failed code=TIMEOUT stage=open");
  });

  it("takes the next free runner ahead of a ready run once it has waited, but never ahead of fast lane or held", async () => {
    const old = new Date(Date.now() - 3 * 60_000);
    const { app, user } = await queued();
    await db.update(formXrays).set({ requestedAt: old }).where(eq(formXrays.applicationId, app.id));
    await seedApplication(db, lever(2));
    const fast = await seedApplication(db, { ...lever(3), fastLane: true });
    const { d } = deps({ turns: createLookTurns() });
    await expect(processXrayLook(job(app.id), "t", d)).rejects.toBeInstanceOf(DelayedError);
    await db.update(applications).set({ status: "FAILED", failureCode: "CANCELLED", failureReason: "test" }).where(eq(applications.id, fast.app.id));
    await db.update(applications).set({ overnightHold: true }).where(eq(applications.id, app.id));
    await expect(processXrayLook(job(app.id), "t", d)).rejects.toBeInstanceOf(DelayedError);
    expect(d.docker.createAndStart).not.toHaveBeenCalled();
    await db.update(applications).set({ overnightHold: false }).where(eq(applications.id, app.id));
    await processXrayLook(job(app.id), "t", d);
    expect((await getXray(db, user.id, app.id))!.state).toBe("DONE");
  });

  it("reads published questions while another read holds the only runner", async () => {
    const turns = createLookTurns();
    const slow = await queued();
    let done!: (r: LookResult) => void;
    const { d } = deps({ turns, look: () => new Promise<LookResult>((r) => (done = r)) });
    const running = processXrayLook(job(slow.app.id), "t", d);
    await new Promise((r) => setTimeout(r, 100));
    const gh = await queued(2, { jobUrl: "https://job-boards.greenhouse.io/acme/jobs/2", jobUrlNormalized: "job-boards.greenhouse.io/acme/jobs/2" });
    const next = await queued(3);
    const other = deps({ turns, published: async () => [question(SHIFT)] });
    await processXrayLook(job(gh.app.id), "t", other.d);
    expect((await getXray(db, gh.user.id, gh.app.id))!.state).toBe("DONE");
    // A second browser read waits its turn.
    await expect(processXrayLook(job(next.app.id), "t", other.d)).rejects.toBeInstanceOf(DelayedError);
    expect(other.d.docker.createAndStart).not.toHaveBeenCalled();
    done(found(SHIFT));
    await running;
  });

  it("gives the runner up to a fast-lane application", async () => {
    const { app, user } = await queued();
    const { d } = deps({ look: () => new Promise<LookResult>(() => {}) });
    const running = processXrayLook(job(app.id), "t", d);
    await new Promise((r) => setTimeout(r, 100));
    await seedApplication(db, { ...lever(3), fastLane: true });
    await expect(running).rejects.toBeInstanceOf(DelayedError);
    expect(d.docker.stopAndRemove).toHaveBeenCalledWith("look-cid");
    expect((await getXray(db, user.id, app.id))!.releasedAt).toBeNull();
  });

  it("is aborted and put back when the worker drains", async () => {
    const { app } = await queued();
    let draining = false;
    const { d } = deps({ look: () => new Promise<LookResult>(() => {}), draining: () => draining });
    const running = processXrayLook(job(app.id), "t", d);
    await new Promise((r) => setTimeout(r, 100));
    draining = true;
    await expect(running).rejects.toBeInstanceOf(DelayedError);
    expect(d.docker.stopAndRemove).toHaveBeenCalled();
    await expect(processXrayLook(job(app.id), "t", d)).rejects.toBeInstanceOf(DelayedError);
    expect(d.docker.createAndStart).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["TIMEOUT", { look: () => new Promise<LookResult>(() => {}), lookTimeoutMs: 80 }],
    ["ERROR", { look: async (): Promise<LookResult> => { throw new Error("page broke"); } }],
  ] as const)("lets the run go after %s", async (code, over) => {
    const { app, user } = await queued();
    const { d, wakeRun } = deps(over);
    await processXrayLook(job(app.id), "t", d);
    expect(await getXray(db, user.id, app.id)).toMatchObject({ state: "FAILED", code, coverage: "not_readable" });
    expect((await getXray(db, user.id, app.id))!.releasedAt).not.toBeNull();
    expect(wakeRun).toHaveBeenCalled();
    expect(d.docker.stopAndRemove).toHaveBeenCalled();
  });

  it("lets the run go when the runner cannot start", async () => {
    const { app, user } = await queued();
    const { d } = deps({ docker: makeDocker({ createAndStart: vi.fn(async () => { throw new Error("no daemon"); }) }) });
    await processXrayLook(job(app.id), "t", d);
    expect((await getXray(db, user.id, app.id))!).toMatchObject({ state: "FAILED", code: "ERROR" });
  });

  it("stops at the daily limit, and fails closed without a counter", async () => {
    const first = await queued();
    const { d } = deps({ dailyLimit: 0 });
    await processXrayLook(job(first.app.id), "t", d);
    expect((await getXray(db, first.user.id, first.app.id))!).toMatchObject({ code: "LIMIT", coverage: "not_readable" });
    await db.update(applications).set({ status: "FAILED", failureCode: "CANCELLED", failureReason: "test" }).where(eq(applications.id, first.app.id));
    const second = await queued();
    const broken = deps({ redis: { incr: async () => { throw new Error("down"); }, decr: async () => 0, expire: async () => 1, set: async () => "OK" } as never });
    await processXrayLook(job(second.app.id), "t", broken.d);
    expect((await getXray(db, second.user.id, second.app.id))!.code).toBe("LIMIT");
    expect(broken.d.docker.createAndStart).not.toHaveBeenCalled();
  });

  it("uses Greenhouse's published questions without a runner", async () => {
    const { app, user } = await queued(1, { jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", jobUrlNormalized: "job-boards.greenhouse.io/acme/jobs/1" });
    const { d } = deps({ published: async () => [question(SHIFT)] });
    await processXrayLook(job(app.id), "t", d);
    expect((await getXray(db, user.id, app.id))!).toMatchObject({ state: "DONE", coverage: "complete" });
    expect(d.docker.createAndStart).not.toHaveBeenCalled();
  });

  it("queues reads for unread applications, and clears leftover containers", async () => {
    const { app } = await seedApplication(db, lever(9));
    const off = await seedApplication(db, lever(10));
    await saveXraySettings(db, off.user.id, { enabled: false, waitMinutes: 30 });
    const enqueueLook = vi.fn(async () => {});
    await sweepXrays({ db, enqueueLook });
    expect(enqueueLook.mock.calls).toEqual([[app.id]]);
    const c = (id: string, kind?: string): ManagedContainer => ({ id, name: id, appId: null, attempt: null, workerHost: "local", deadline: new Date(Date.now() + 60_000), state: "running", ...(kind ? { kind } : {}) });
    const docker = makeDocker({ listManaged: vi.fn(async () => [c("a", "look"), c("b")]) });
    await removeLeftoverLooks({ docker, workerHost: "local" });
    expect(vi.mocked(docker.forceRemove).mock.calls).toEqual([["a"]]);
    // The reaper leaves a live look alone, and removes one past its deadline.
    const cfg = { humanWaitTimeoutMs: 1000, graceMs: 1000 };
    expect(decideReconcile([c("a", "look")], [], new Date(), cfg)).toEqual([]);
    expect(decideReconcile([c("a", "look")], [], new Date(Date.now() + 120_000), cfg)).toHaveLength(1);
  });
});

describe("waiting, release and ownership", () => {
  const gated = (s: Awaited<ReturnType<typeof seedApplication>>, over: Record<string, unknown> = {}) => ({
    id: s.app.id, userId: s.user.id, url: s.app.jobUrl, fastLane: false, overnightHold: false, attemptCount: 0, startedAt: null, ...over,
  });
  const gate = { log: pino({ level: "silent" }), keyring: null };

  it("holds a new run for its read and answers, then lets go", async () => {
    const s = await seedApplication(db, lever(1));
    const enqueueLook = vi.fn(async () => {});
    const d = { db, enqueueLook, ...gate };
    expect(await xrayHold(d, gated(s))).toBe(5000);
    expect(enqueueLook).toHaveBeenCalledWith(s.app.id);
    await processXrayLook(job(s.app.id), "t", deps().d);
    expect(await xrayHold(d, gated(s))).toBeGreaterThan(0);
    expect((await xrayWaitingIds(db, new Date())).has(s.app.id)).toBe(true);
    // Thirty minutes later it runs as usual.
    expect(await xrayHold(d, gated(s), new Date(Date.now() + 31 * 60_000))).toBeNull();
    expect((await getXray(db, s.user.id, s.app.id))!.releasedAt).not.toBeNull();
  });

  it("never holds fast-lane, overnight or retried runs, and never holds on a failure", async () => {
    const s = await seedApplication(db, lever(1));
    const d = { db, enqueueLook: vi.fn(async () => {}), ...gate };
    for (const over of [{ fastLane: true }, { overnightHold: true }, { attemptCount: 1 }]) expect(await xrayHold(d, gated(s, over))).toBeNull();
    expect(await xrayHold({ db, enqueueLook: async () => { throw new Error("redis down"); }, ...gate }, gated(s))).toBeNull();
  });

  it("saves one answer for every application and releases them; another user can do nothing", async () => {
    const a = await queued(1);
    const b = await seedApplication(db, { ...lever(2), userId: a.user.id, candidateProfileId: a.profile.id });
    await db.insert(formXrays).values({ applicationId: b.app.id, userId: a.user.id });
    for (const id of [a.app.id, b.app.id]) {
      await db.update(formXrays).set({ state: "DONE", coverage: "complete", questions: [question(SHIFT)], waitUntil: new Date(Date.now() + 60_000) }).where(eq(formXrays.applicationId, id));
    }
    const stranger = await seedApplication(db, { ...lever(3), status: "FAILED", failureCode: "CANCELLED", failureReason: "test" });
    const [ask] = (await loadAskBoard(db, a.user.id, null)).ask;
    expect(ask!.members).toHaveLength(2);

    expect(await saveAskAnswer(db, stranger.user.id, null, ask!.key, ["Nights"])).toEqual({ ok: false, error: "gone" });
    expect(await releaseXray(db, stranger.user.id, a.app.id)).toBe(false);
    expect(await loadXrayViews(db, stranger.user.id, null, { applicationIds: [a.app.id] })).toEqual([]);

    const saved = await saveAskAnswer(db, a.user.id, null, ask!.key, ["Nights"]);
    expect(saved.ok && saved.woken.map((w) => w.applicationId).sort()).toEqual([a.app.id, b.app.id].sort());
    expect(await listLearnedAnswers(db, a.user.id)).toHaveLength(1);
    // The answer lives with the saved answers only, never in the form read.
    expect(JSON.stringify(await db.select().from(formXrays))).not.toContain("Nights");
    await db.delete(learnedAnswers);
  });
});

describe("a group's test run", () => {
  const runDeps = (filler: FormFiller, over: Partial<RunDeps> = {}): RunDeps => ({
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker: makeDocker(), env: { ...env, MAX_RUNNERS: 10, MAX_ACTIVE_RUNS: 10 }, seccompProfileJson: "{}", filler, loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => ({}) as never, close: async () => {} }), log: pino({ level: "silent" }), active: new Map(), batch: true, ...over,
  });
  const filler = (run: () => AsyncGenerator<StepResult>): FormFiller => ({ matches: () => true, run });
  const runJob = (id: string) => ({ data: { applicationId: id, attempt: 0 }, moveToDelayed: vi.fn(async () => {}) }) as never;

  async function group() {
    const a = await seedApplication(db, lever(1));
    const rest = [];
    for (const n of [2, 3]) rest.push((await seedApplication(db, { ...lever(n), userId: a.user.id, candidateProfileId: a.profile.id })).app);
    return { user: a.user, first: a.app, rest };
  }

  it("delays a new run while its form is read, without starting a runner", async () => {
    const { app } = await seedApplication(db, lever(1));
    const enqueueLook = vi.fn(async () => {});
    const d = runDeps(filler(async function* () {}), { xray: { keyring: null, enqueueLook } });
    await expect(processApplicationRun(runJob(app.id), "t", d)).rejects.toBeInstanceOf(DelayedError);
    expect(enqueueLook).toHaveBeenCalledWith(app.id);
    expect(d.docker.createAndStart).not.toHaveBeenCalled();
  });

  it("holds the rest after a filler failure, says so, and lets the user out", async () => {
    const { user, first, rest } = await group();
    const push = vi.fn(async () => ({}) as never);
    const broken = filler(async function* () { throw new Error("Lever application form not found"); });
    await processApplicationRun(runJob(first.id), "t", runDeps(broken, { push }));
    const [held] = await heldGroups(db, user.id);
    expect(held!.applicationIds.sort()).toEqual(rest.map((r) => r.id).sort());
    expect(push).toHaveBeenCalledWith(user.id, { title: "ApplyOS", body: "A test run didn't work, so 2 applications are on hold", url: "/applications" });
    await expect(processApplicationRun(runJob(rest[0]!.id), "t", runDeps(broken))).rejects.toBeInstanceOf(DelayedError);

    const stranger = await seedApplication(db, { ...lever(8), status: "FAILED", failureCode: "CANCELLED", failureReason: "test" });
    expect(await liftHold(db, stranger.user.id, held!.family, "all")).toBe(false);
    expect(await liftHold(db, user.id, held!.family, "all")).toBe(true);
    expect(await heldGroups(db, user.id)).toEqual([]);
  });

  it("does not hold a group when the run only needs an answer", async () => {
    const { user, first, rest } = await group();
    const app = { userId: user.id, applicationId: first.id, url: first.jobUrl };
    expect(await takeCanaryTurn(db, app, new Date())).toBe("test");
    expect(await recordCanaryResult(db, app, "passed", new Date())).toBe(false);
    expect(await takeCanaryTurn(db, { ...app, applicationId: rest[0]!.id }, new Date())).toBe("go");
    expect(await heldGroups(db, user.id)).toEqual([]);
  });
});

describe("why a look failed", () => {
  it("logs the stage and a class, never the message or address", async () => {
    const { app } = await queued();
    const lines: string[] = [];
    const { d } = deps({
      log: pino({ level: "trace" }, { write: (line: string) => void lines.push(line) }),
      look: async (): Promise<LookResult> => {
        throw new Error("page.evaluate: Execution context was destroyed at https://x.test/?token=sekrit");
      },
    });
    await processXrayLook(job(app.id), "t", d);
    const failed = JSON.parse(lines.find((l) => l.includes("xray.visit_failed"))!) as Record<string, unknown>;
    expect(failed).toMatchObject({ applicationId: app.id, stage: "open", code: "CONTEXT_LOST" });
    expect(lines.join("")).not.toContain("sekrit");
    expect(formatLogLine(JSON.stringify(failed), app.id)).toContain("code=CONTEXT_LOST stage=open");
    expect(failureClass(Object.assign(new Error("boom"), { statusCode: 500 }))).toBe("DOCKER_500");
    expect(failureClass(new Error("page.goto: net::ERR_ABORTED at https://x.test/"))).toBe("NAV_ABORTED");
    expect(failureClass(new Error("something else"))).toBe("OTHER");
  });

  it("offers the page it read for a form copy, and a failing copy changes nothing", async () => {
    const { app, user } = await queued();
    const keepForm = vi.fn(async () => {
      throw new Error("disk full");
    });
    const { d } = deps({ keepForm });
    await processXrayLook(job(app.id), "t", d);
    expect(keepForm).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: app.id, userId: user.id }), expect.objectContaining({ coverage: "complete" }));
    expect((await getXray(db, user.id, app.id))!).toMatchObject({ state: "DONE", coverage: "complete" });
  });
});
