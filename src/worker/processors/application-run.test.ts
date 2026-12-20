import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import pino from "pino";
import { Redis } from "ioredis";
import { applicationEvents, applications, candidateProfiles } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { sendRunSignal } from "@/queue/enqueue";
import { loadWorkerEnv } from "../env";
import type { DockerClient } from "../docker/client";
import type { FileUpload, FillerContext, FormFiller, StepResult } from "../automation/types";
import { processApplicationRun, type RunDeps } from "./application-run";

const PORT = 6400 + Math.floor(Math.random() * 400);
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

const baseEnv = {
  DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
  HUMAN_WAIT_TIMEOUT_MS: "20000", RUN_TIMEOUT_MS: "60000",
};

function makeDocker(over: Partial<DockerClient> = {}) {
  const removed: string[] = [];
  const docker: DockerClient = {
    createAndStart: vi.fn(async () => "cid-1"),
    waitHealthy: vi.fn(async () => {}),
    stopAndRemove: vi.fn(async (id: string) => void removed.push(id)),
    listManaged: vi.fn(async () => []),
    ...over,
  };
  return { docker, removed };
}

function makeDeps(filler: FormFiller, docker: DockerClient, env: Record<string, string> = {}): RunDeps {
  return {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker, env: loadWorkerEnv({ ...baseEnv, ...env } as never), seccompProfileJson: "{}", filler, loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => ({}) as never, close: async () => {} }),
    log: pino({ level: "silent" }), active: new Map(),
  };
}

const scripted = (steps: StepResult[] | (() => AsyncGenerator<StepResult>)): FormFiller => ({
  matches: () => true,
  run: typeof steps === "function" ? steps : async function* () { for (const s of steps) yield s; },
});
const neverResolved = async () => false;
const job = (id: string, attempt = 0) => ({ data: { applicationId: id, attempt } }) as never;

async function waitForStatus(id: string, status: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const [a] = await db.select({ s: applications.status }).from(applications).where(eq(applications.id, id));
    if (a.s === status) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${status}`);
}
const finalState = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0];
const eventPath = async (id: string) =>
  (await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, id)).orderBy(applicationEvents.createdAt))
    .map((e) => `${e.fromStatus}>${e.toStatus}`);

describe("processApplicationRun", () => {
  it("happy path: pauses for a human, resumes on signal, submits, tears the container down", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    const filler = scripted([
      { kind: "CONTINUE" },
      { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: neverResolved },
      { kind: "SUBMITTED" },
    ]);
    const run = processApplicationRun(job(app.id), "t", makeDeps(filler, docker));

    await waitForStatus(app.id, "AWAITING_HUMAN");
    const mid = await finalState(app.id);
    expect(mid).toMatchObject({ humanActionReason: "CAPTCHA", containerId: "cid-1", vncWsPort: 6080, runnerHost: `applyos-run-${app.id}` });
    await sendRunSignal(redis, app.id, { kind: "RESUME", attempt: 0, actor: "USER", at: new Date().toISOString() });
    await run;

    const done = await finalState(app.id);
    expect(done).toMatchObject({ status: "SUBMITTED", containerId: null, vncWsPort: null, runnerHost: null });
    expect(done.submittedAt).toBeInstanceOf(Date);
    expect(await eventPath(app.id)).toEqual(["QUEUED>RUNNING", "RUNNING>AWAITING_HUMAN", "AWAITING_HUMAN>RUNNING", "RUNNING>SUBMITTED"]);
    expect(removed).toEqual(["cid-1"]);
    expect(await redis.exists(`applyos:run:${app.id}:heartbeat`)).toBe(0);
  });

  it("CANCEL while awaiting a human fails the run as CANCELLED", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    const run = processApplicationRun(job(app.id), "t", makeDeps(scripted([{ kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: neverResolved }]), docker));
    await waitForStatus(app.id, "AWAITING_HUMAN");
    await sendRunSignal(redis, app.id, { kind: "CANCEL", attempt: 0, actor: "USER", at: new Date().toISOString() });
    await run;
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
    expect(removed).toEqual(["cid-1"]);
  });

  it("CANCEL while RUNNING aborts the automation", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker();
    const filler = scripted(async function* (): AsyncGenerator<StepResult> {
      for (let i = 0; i < 200; i++) { yield { kind: "CONTINUE" }; await new Promise((r) => setTimeout(r, 50)); }
    });
    const run = processApplicationRun(job(app.id), "t", makeDeps(filler, docker));
    await waitForStatus(app.id, "RUNNING");
    await new Promise((r) => setTimeout(r, 400));
    await sendRunSignal(redis, app.id, { kind: "CANCEL", attempt: 0, actor: "USER", at: new Date().toISOString() });
    await run;
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
  });

  it("times out waiting for a human", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    await processApplicationRun(
      job(app.id), "t",
      makeDeps(scripted([{ kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: neverResolved }]), docker, { HUMAN_WAIT_TIMEOUT_MS: "1500" }),
    );
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "HUMAN_TIMEOUT" });
    expect(removed).toEqual(["cid-1"]);
  });

  it("a human-resolved page check resumes without a signal", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker();
    let polls = 0;
    const filler = scripted([
      { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: async () => ++polls > 1 },
      { kind: "SUBMITTED" },
    ]);
    await processApplicationRun(job(app.id), "t", makeDeps(filler, docker));
    expect((await finalState(app.id)).status).toBe("SUBMITTED");
  });

  it("automation errors become AUTOMATION_ERROR and still clean up", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    const filler = scripted(async function* (): AsyncGenerator<StepResult> { throw new Error("selector exploded"); });
    await processApplicationRun(job(app.id), "t", makeDeps(filler, docker));
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "AUTOMATION_ERROR", failureReason: "selector exploded" });
    expect(removed).toEqual(["cid-1"]);
  });

  it("container start failure after retries -> CONTAINER_START_FAILED", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker({ createAndStart: vi.fn(async () => { throw new Error("no daemon"); }) });
    await processApplicationRun(job(app.id), "t", makeDeps(scripted([]), docker));
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CONTAINER_START_FAILED" });
    expect(docker.createAndStart).toHaveBeenCalledTimes(3);
  }, 30_000);

  it("shutdown abort fails the run as WORKER_SHUTDOWN", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    const deps = makeDeps(scripted([{ kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: neverResolved }]), docker);
    const run = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    const { abortAllRuns } = await import("./application-run");
    abortAllRuns(deps.active);
    await run;
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "WORKER_SHUTDOWN" });
    expect(removed).toEqual(["cid-1"]);
  });

  it("skips stale jobs (wrong attempt or not QUEUED) without touching Docker", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker();
    await processApplicationRun(job(app.id, 5), "t", makeDeps(scripted([]), docker));
    expect((await finalState(app.id)).status).toBe("QUEUED");
    expect(docker.createAndStart).not.toHaveBeenCalled();
  });
});

describe("filler context wiring", () => {
  const KEY = "resumes/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.pdf";
  const upload: FileUpload = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-") };
  const capture = () => {
    const seen: FillerContext[] = [];
    const filler: FormFiller = {
      matches: () => true,
      async *run(c) {
        seen.push(c);
        yield { kind: "SUBMITTED" };
      },
    };
    return { seen, filler };
  };
  const richProfile = (profileId: string) =>
    db.update(candidateProfiles).set({
      resumeData: {
        schemaVersion: 1,
        basics: { fullName: "Grace Hopper", email: "grace@example.com", phone: "555-0100", location: { city: "Wilmington", region: "NC", country: "US" }, links: [{ label: "LinkedIn", url: "https://linkedin.com/in/gh" }] },
        work: [{ company: "Navy", title: "Rear Admiral", startDate: "2000-01", endDate: null, highlights: [] }], education: [], skills: [], certifications: [], projects: [],
      },
      preferences: { workAuthorization: "US citizen", requiresSponsorship: false },
      baseResumeKey: KEY,
    }).where(eq(candidateProfiles.id, profileId));

  it("hands the filler answers built from resume + preferences and the loaded resume", async () => {
    const { app, profile } = await seedApplication(db);
    await richProfile(profile.id);
    const { seen, filler } = capture();
    const loadResume = vi.fn(async () => upload);
    await processApplicationRun(job(app.id), "t", { ...makeDeps(filler, makeDocker().docker), loadResume });

    expect(loadResume).toHaveBeenCalledWith(KEY);
    expect(seen).toHaveLength(1);
    expect(seen[0].profile).toMatchObject({
      fullName: "Grace Hopper", email: "grace@example.com", resume: upload,
      answers: { firstName: "Grace", lastName: "Hopper", phone: "555-0100", city: "Wilmington", linkedinUrl: "https://linkedin.com/in/gh", currentCompany: "Navy", authorizedToWorkInUS: true, requiresSponsorship: false },
    });
    expect((await finalState(app.id)).status).toBe("SUBMITTED");
  });

  it("a resume that cannot be loaded does not fail the run", async () => {
    const { app, profile } = await seedApplication(db);
    await richProfile(profile.id);
    const { seen, filler } = capture();
    await processApplicationRun(job(app.id), "t", { ...makeDeps(filler, makeDocker().docker), loadResume: async () => { throw new Error("disk gone"); } });
    expect(seen[0].profile.resume).toBeNull();
    expect((await finalState(app.id)).status).toBe("SUBMITTED");
  });

  it("with no stored resume key nothing is loaded", async () => {
    const { app } = await seedApplication(db);
    const { seen, filler } = capture();
    const loadResume = vi.fn(async () => upload);
    await processApplicationRun(job(app.id), "t", { ...makeDeps(filler, makeDocker().docker), loadResume });
    expect(loadResume).not.toHaveBeenCalled();
    expect(seen[0].profile.resume).toBeNull();
  });

  it("never reads another user's profile, even if the application points at it", async () => {
    const mine = await seedApplication(db);
    const theirs = await seedApplication(db);
    await richProfile(theirs.profile.id);
    await db.update(applications).set({ candidateProfileId: theirs.profile.id }).where(eq(applications.id, mine.app.id));
    const { seen, filler } = capture();
    const loadResume = vi.fn(async () => upload);
    await processApplicationRun(job(mine.app.id), "t", { ...makeDeps(filler, makeDocker().docker), loadResume });
    expect(seen).toHaveLength(0);
    expect(loadResume).not.toHaveBeenCalled();
    expect(await finalState(mine.app.id)).toMatchObject({ status: "FAILED", failureCode: "AUTOMATION_ERROR" });
  });
});
