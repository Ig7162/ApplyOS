import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { CODE_MESSAGE, MAIL_WORDS } from "@/domain/verification-mail";
import { controlInputKey } from "@/lib/redis";
import pino from "pino";
import { Redis } from "ioredis";
import { getRunReport } from "@/db/run-reports";
import { getRunTimeline } from "@/db/run-timeline";
import { runStepEventSchema, runStepsChannel } from "@/domain/run-timeline";
import { getLatestTailored, getTailoringState, insertDraft, updateTailored } from "@/db/tailored-resumes";
import { reportEntry } from "@/domain/fill-report";
import { applicationEvents, applications, candidateProfiles, submissions } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { retryApplication } from "@/db/applications";
import { loadPrepared } from "@/db/prepared";
import { listLearnedAnswers } from "@/db/learned-answers";
import { HandoffCapError } from "../automation/form-not-found";
import { sendRunSignal } from "@/queue/enqueue";
import { transitionApplication } from "@/db/application-transitions";
import { encryptEeo, parseEeoKey } from "@/lib/eeo-crypto";
import { loadWorkerEnv } from "../env";
import type { DockerClient } from "../docker/client";
import type { FileUpload, FillerContext, FormFiller, StepResult } from "../automation/types";
import { DelayedError } from "bullmq";
import { requestRunCancel, enforceCancelFallback, CANCEL_FALLBACK_MS } from "@/db/run-cancel";
import { closeWithin } from "../shutdown";
import { abortAllRuns } from "./application-run";
import { EgressUnavailableError, MAX_AUTO_RETRIES, processApplicationRun, type RunDeps } from "./application-run";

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
  // Tests share one database and some leave rows live; the gating tests set their own limits.
  MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000",
};

function makeDocker(over: Partial<DockerClient> = {}) {
  const removed: string[] = [];
  const killed: string[] = [];
  const docker: DockerClient = {
    createAndStart: vi.fn(async () => "cid-1"),
    waitHealthy: vi.fn(async () => {}),
    inspectRunner: vi.fn(async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" })),
    runnerAddress: vi.fn(async () => "172.30.0.5"),
    stopAndRemove: vi.fn(async (id: string) => void removed.push(id)),
    forceRemove: vi.fn(async (id: string) => void killed.push(id)),
    listManaged: vi.fn(async () => []),
    ...over,
  };
  return { docker, removed, killed };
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
const job = (id: string, attempt = 0, extra: Record<string, unknown> = {}) => ({ data: { applicationId: id, attempt }, ...extra }) as never;
/** A job whose automatic retries are used up, so a transient failure is final. */
const lastTryJob = (id: string) => ({ data: { applicationId: id, attempt: 0, autoRetries: MAX_AUTO_RETRIES } }) as never;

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

  it("uses the container IP for both the health and CDP URLs", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker({ runnerAddress: vi.fn(async () => "172.30.0.9") });
    const deps = makeDeps(scripted([{ kind: "SUBMITTED" }]), docker);
    const connectBrowser = vi.fn(deps.connectBrowser);
    await processApplicationRun(job(app.id), "t", { ...deps, connectBrowser });

    expect(docker.runnerAddress).toHaveBeenCalledWith("cid-1", deps.env.RUNNER_NETWORK);
    expect(vi.mocked(docker.waitHealthy).mock.calls[0]?.[0]).toBe("http://172.30.0.9:9223/healthz");
    expect(connectBrowser.mock.calls[0]?.[0]).toBe("ws://172.30.0.9:9223/cdp");
  });

  it("falls back to the hostname when no IP is available", { timeout: 20_000 }, async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker({ runnerAddress: vi.fn(async () => null) });
    const deps = makeDeps(scripted([{ kind: "SUBMITTED" }]), docker);
    const connectBrowser = vi.fn(deps.connectBrowser);
    await processApplicationRun(job(app.id), "t", { ...deps, connectBrowser });

    expect(vi.mocked(docker.waitHealthy).mock.calls[0]?.[0]).toBe(`http://applyos-run-${app.id}:9223/healthz`);
    expect(connectBrowser.mock.calls[0]?.[0]).toBe(`ws://applyos-run-${app.id}:9223/cdp`);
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

  it("parks the work instead of failing when the human wait times out", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    await processApplicationRun(
      job(app.id), "t",
      makeDeps(scripted([{ kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: neverResolved }]), docker, { HUMAN_WAIT_TIMEOUT_MS: "1500" }),
    );
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", containerId: null, vncWsPort: null });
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

  /** One automatic restart: the failure is recorded, then the run is queued again for later. */
  async function restarted(id: string, run: Promise<void>, code: string) {
    await expect(run).rejects.toBeInstanceOf(DelayedError);
    expect(await finalState(id)).toMatchObject({ status: "QUEUED", attemptCount: 1 });
    const evs = await ctx.db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, id));
    expect(evs.some((e) => (e.metadata as Record<string, unknown>).recovery === code)).toBe(true);
  }
  const delayed = (id: string) => ({ data: { applicationId: id, attempt: 0 }, updateData: vi.fn(async () => {}), moveToDelayed: vi.fn(async () => {}) }) as never;

  it("an automation error starts the run again, and still cleans up", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    const filler = scripted(async function* (): AsyncGenerator<StepResult> { throw new Error("selector exploded"); });
    await restarted(app.id, processApplicationRun(delayed(app.id), "t", makeDeps(filler, docker)), "AUTOMATION_ERROR");
    expect(removed).toEqual(["cid-1"]);
  });

  it("container start failure after retries -> CONTAINER_START_FAILED", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker({ createAndStart: vi.fn(async () => { throw new Error("no daemon"); }) });
    await processApplicationRun(lastTryJob(app.id), "t", makeDeps(scripted([]), docker));
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CONTAINER_START_FAILED" });
    expect(docker.createAndStart).toHaveBeenCalledTimes(3);
  }, 30_000);

  it("health failure reports container state and log tail, and still removes the container", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker({
      waitHealthy: vi.fn(async () => { throw new Error("runner not healthy within 5000ms: TypeError: fetch failed"); }),
      inspectRunner: vi.fn(async () => ({ status: "exited", exitCode: 1, oomKilled: false, logTail: "line one\nChromium crashed" })),
    });
    await processApplicationRun(lastTryJob(app.id), "t", makeDeps(scripted([]), docker));
    const state = await finalState(app.id);
    expect(state).toMatchObject({ status: "FAILED", failureCode: "CONTAINER_START_FAILED" });
    const reason = state?.failureReason ?? "";
    expect(reason).toContain("fetch failed");
    expect(reason).toContain("container status=exited exitCode=1 oom=false");
    expect(reason).toContain("logs: line one | Chromium crashed");
    expect(reason).not.toContain("\n");
    expect(reason.length).toBeLessThanOrEqual(1500);
    expect(docker.createAndStart).toHaveBeenCalledTimes(3);
    expect(removed).toEqual(["cid-1", "cid-1", "cid-1"]);
  }, 30_000);

  it("fails fast when the container is no longer alive, using the configured timeout", async () => {
    const { app } = await seedApplication(db);
    const waitHealthy = vi.fn(async (_url: string, _timeoutMs: number, _signal?: AbortSignal, isAlive?: () => Promise<boolean>) => {
      if (!isAlive) throw new Error("no isAlive hook passed");
      if (!(await isAlive())) throw new Error("runner container is not running (stopped before becoming healthy)");
    });
    const { docker, removed } = makeDocker({
      waitHealthy,
      inspectRunner: vi.fn(async () => ({ status: "exited", exitCode: 137, oomKilled: true, logTail: "Killed" })),
    });
    await processApplicationRun(lastTryJob(app.id), "t", makeDeps(scripted([]), docker, { RUNNER_HEALTH_TIMEOUT_MS: "7000" }));
    const state = await finalState(app.id);
    expect(state?.failureReason).toContain("runner container is not running");
    expect(state?.failureReason).toContain("exitCode=137 oom=true");
    expect(waitHealthy).toHaveBeenCalledWith(expect.any(String), 7000, expect.anything(), expect.any(Function));
    expect(removed.length).toBe(3);
  }, 30_000);

  it("re-queues a transient start failure with a delay instead of failing", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker({ createAndStart: vi.fn(async () => { throw new Error("boom"); }) });
    const updateData = vi.fn(async () => {});
    const moveToDelayed = vi.fn(async () => {});
    const j = { data: { applicationId: app.id, attempt: 0 }, updateData, moveToDelayed } as never;
    await expect(processApplicationRun(j, "tok", makeDeps(scripted([]), docker))).rejects.toBeInstanceOf(DelayedError);
    expect(await finalState(app.id)).toMatchObject({ status: "QUEUED", attemptCount: 1, failureCode: null });
    expect(updateData).toHaveBeenCalledWith({ applicationId: app.id, attempt: 1, autoRetries: 1 });
    expect(moveToDelayed).toHaveBeenCalledWith(expect.any(Number), "tok");
  }, 30_000);

  it("a transient navigation error after the retries becomes NETWORK_ERROR with a clear message", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker();
    const filler = scripted(async function* () { throw new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://x.example/secret-token"); });
    await processApplicationRun(lastTryJob(app.id), "t", makeDeps(filler, docker));
    const state = await finalState(app.id);
    expect(state).toMatchObject({ status: "FAILED", failureCode: "NETWORK_ERROR" });
    expect(state?.failureReason).toMatch(/^Couldn't reach the job site through the egress proxy after 5 tries/);
    expect(state?.failureReason).toContain("ERR_TUNNEL_CONNECTION_FAILED");
    expect(state?.failureReason).not.toContain("secret-token");
  });

  it("an error that keeps coming back ends as prepared after two restarts, never a bare failure", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker();
    const filler = scripted(async function* () { throw new Error("Greenhouse application form not found on the page"); });
    for (const attempt of [0, 1]) {
      const j = { data: { applicationId: app.id, attempt }, updateData: vi.fn(async () => {}), moveToDelayed: vi.fn(async () => {}) } as never;
      await expect(processApplicationRun(j, "t", makeDeps(filler, docker))).rejects.toBeInstanceOf(DelayedError);
    }
    await processApplicationRun(job(app.id, 2), "t", makeDeps(filler, docker));
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", attemptCount: 2 });
  });

  it("preflight failure keeps the application QUEUED and throws a retryable error", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker();
    const deps = makeDeps(scripted([]), docker, { RUNNER_EGRESS_PROXY: "http://egress-proxy:3128" });
    deps.preflight = async () => ({ ok: false, reason: "egress proxy could not reach the job site (HTTP 503)" });
    const j = job(app.id, 0, { attemptsMade: 1, opts: { attempts: 5 } });
    await expect(processApplicationRun(j, "t", deps)).rejects.toBeInstanceOf(EgressUnavailableError);
    expect(await finalState(app.id)).toMatchObject({ status: "QUEUED" });
    expect(docker.createAndStart).not.toHaveBeenCalled();
  });

  it("preflight failure on the last try fails the application as NETWORK_ERROR", async () => {
    const { app } = await seedApplication(db);
    const { docker } = makeDocker();
    const deps = makeDeps(scripted([]), docker, { RUNNER_EGRESS_PROXY: "http://egress-proxy:3128" });
    deps.preflight = async () => ({ ok: false, reason: "egress proxy unreachable (ECONNREFUSED)" });
    await processApplicationRun(job(app.id, 0, { attemptsMade: 4, opts: { attempts: 5 } }), "t", deps);
    const state = await finalState(app.id);
    expect(state).toMatchObject({ status: "FAILED", failureCode: "NETWORK_ERROR" });
    expect(state?.failureReason).toContain("after 5 tries");
    expect(docker.createAndStart).not.toHaveBeenCalled();
  });

  it("shutdown abort keeps a waiting run as prepared", async () => {
    const { app } = await seedApplication(db);
    const { docker, removed } = makeDocker();
    const deps = makeDeps(scripted([{ kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: neverResolved }]), docker);
    const run = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    const { abortAllRuns } = await import("./application-run");
    abortAllRuns(deps.active);
    await run;
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED" });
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
      fullName: "Grace Hopper", email: "grace@example.com", resume: { ...upload, name: "Grace_Hopper_Resume.pdf" },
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

  describe("EEO answers", () => {
    const keyA = { current: parseEeoKey("a".repeat(64)), previous: [] };
    const keyB = { current: parseEeoKey("b".repeat(64)), previous: [] };
    const answers = { gender: "Female", raceEthnicity: ["White"], hispanicLatino: false, veteranStatus: "I am not a protected veteran", disabilityStatus: "DECLINE" } as const;
    const store = (profileId: string, consentedAt: string | null, ring = keyA) =>
      db.update(candidateProfiles).set({ eeoDefaults: encryptEeo({ ...answers, raceEthnicity: [...answers.raceEthnicity], consentedAt }, profileId, ring) }).where(eq(candidateProfiles.id, profileId));
    const lines: string[] = [];
    const logged = (filler: FormFiller, keyring: () => typeof keyA | null) => {
      lines.length = 0;
      const sink = { write: (l: string) => void lines.push(l) };
      return { ...makeDeps(filler, makeDocker().docker), eeoKeyring: keyring, log: pino({ level: "info" }, sink) };
    };

    it("decrypts in-process and passes a separate eeo object when the user consented", async () => {
      const { app, profile } = await seedApplication(db);
      await store(profile.id, "2026-01-01T00:00:00.000Z");
      const { seen, filler } = capture();
      await processApplicationRun(job(app.id), "t", logged(filler, () => keyA));
      expect(seen[0].eeo).toEqual(answers);
      expect(JSON.stringify(seen[0].profile)).not.toContain("protected veteran");
      expect(lines.join("\n")).not.toContain("protected veteran");
    });

    it("no consent -> eeo is null and nothing is logged about it", async () => {
      const { app, profile } = await seedApplication(db);
      await store(profile.id, null);
      const { seen, filler } = capture();
      await processApplicationRun(job(app.id), "t", logged(filler, () => keyA));
      expect(seen[0].eeo).toBeNull();
      expect(lines.join("\n")).not.toContain("eeo_unavailable");
    });

    it.each([
      ["wrong key", () => keyB],
      ["no key", () => null],
    ])("%s -> eeo is null and only 'eeo_unavailable' is logged", async (_n, ring) => {
      const { app, profile } = await seedApplication(db);
      await store(profile.id, "2026-01-01T00:00:00.000Z");
      const { seen, filler } = capture();
      await processApplicationRun(job(app.id), "t", logged(filler, ring));
      expect(seen[0].eeo).toBeNull();
      const all = lines.join("\n");
      expect(all).toContain("eeo_unavailable");
      expect(all).not.toMatch(/protected veteran|Female|White/);
      expect((await finalState(app.id)).status).toBe("SUBMITTED");
    });
  });
});

describe("AI step wiring", () => {
  it("gives the filler a session for the application's owner and stores the review detail", async () => {
    const { app, user } = await seedApplication(db);
    const id = app.id;
    const userId = user.id;
    const seen: Array<{ userId: string; company: string }> = [];
    let gotAi = false;
    const session = { context: {}, facts: {}, ask: vi.fn(), usage: () => ({ calls: 0, byProvider: {} }) } as never;
    const filler: FormFiller = {
      matches: () => true,
      run: async function* (c: FillerContext) {
        gotAi = c.ai === session;
        yield { kind: "NEEDS_HUMAN", reason: "CAPTCHA", detail: "AI drafted 1 answer: Why us?", isResolved: neverResolved };
        yield { kind: "SUBMITTED" };
      },
    };
    const deps = makeDeps(filler, makeDocker().docker);
    deps.ai = {
      createSession: (owner, context) => {
        seen.push({ userId: owner, company: context.job.company });
        return session;
      },
    };
    const running = processApplicationRun(job(id), "t", deps);
    await waitForStatus(id, "AWAITING_HUMAN");
    expect((await getOwnedLiveSummary(db, userId, id))?.humanActionDetail).toBe("AI drafted 1 answer: Why us?");
    await sendRunSignal(redis, id, { kind: "RESUME", attempt: 0, actor: "USER", userId, at: new Date().toISOString() });
    await running;
    await waitForStatus(id, "SUBMITTED");
    expect(gotAi).toBe(true);
    expect(seen).toEqual([{ userId, company: expect.any(String) }]);
  });
});

describe("run report", () => {
  it("is saved when the run pauses for a human and updated when it ends", async () => {
    const { app, user } = await seedApplication(db);
    const keyring = { current: parseEeoKey("b".repeat(64)), previous: [] };
    const entry = (label: string) => reportEntry({ label, kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Sentinel" });
    const filler: FormFiller = {
      matches: () => true,
      run: async function* (c: FillerContext) {
        c.report?.(entry("first"));
        yield { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: neverResolved };
        c.report?.(entry("second"));
        yield { kind: "SUBMITTED" };
      },
    };
    const running = processApplicationRun(job(app.id), undefined, { ...makeDeps(filler, makeDocker().docker), eeoKeyring: () => keyring });
    await waitForStatus(app.id, "AWAITING_HUMAN");
    const paused = await getRunReport(db, user.id, app.id, keyring);
    expect(paused?.readable && paused.view.counts.filled).toBe(1);

    await sendRunSignal(redis, app.id, { kind: "RESUME", attempt: 0, actor: "USER", userId: user.id, at: new Date().toISOString() });
    await running;
    const done = await getRunReport(db, user.id, app.id, keyring);
    expect(done?.readable && done.view.counts.filled).toBe(2);
  });
});

describe("hard abort", () => {
  const cancelSignal = (id: string) => sendRunSignal(redis, id, { kind: "CANCEL", attempt: 0, actor: "USER", at: new Date().toISOString() });
  const failedEvents = async (id: string) => (await eventPath(id)).filter((e) => e.endsWith(">FAILED"));

  /** A filler stuck in a call that never returns, not even after the browser is gone. */
  const hung = () => {
    let entered = () => {};
    const inStep = new Promise<void>((r) => { entered = r; });
    const filler = scripted(async function* (): AsyncGenerator<StepResult> {
      entered();
      await new Promise(() => {});
    });
    return { filler, inStep };
  };
  const withBrowser = (filler: FormFiller, docker: DockerClient) => {
    const close = vi.fn(async () => {});
    const deps: RunDeps = { ...makeDeps(filler, docker), connectBrowser: async () => ({ page: async () => ({}) as never, close }) };
    return { deps, close };
  };

  it("cancel during a hung step closes the browser and removes the container within a second or two", async () => {
    const { app } = await seedApplication(db);
    const { docker, killed } = makeDocker();
    const { filler, inStep } = hung();
    const { deps, close } = withBrowser(filler, docker);
    const run = processApplicationRun(job(app.id), "t", deps);
    await inStep;
    const started = Date.now();
    await cancelSignal(app.id);
    await run;
    expect(Date.now() - started).toBeLessThan(1500);
    expect(close).toHaveBeenCalledTimes(1);
    expect(killed).toEqual(["cid-1"]);
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED", containerId: null });
    expect(await failedEvents(app.id)).toEqual(["RUNNING>FAILED"]);
  });

  it("a cancel sent while the runner is still starting is not lost, and the late container is removed", async () => {
    const { app } = await seedApplication(db);
    let finish: (id: string) => void = () => {};
    let creating = () => {};
    const started = new Promise<void>((r) => { creating = r; });
    const { docker, killed } = makeDocker({
      createAndStart: vi.fn(() => { creating(); return new Promise<string>((r) => { finish = r; }); }),
    });
    const run = processApplicationRun(job(app.id), "t", makeDeps(scripted([]), docker));
    await started;
    await cancelSignal(app.id);
    await run;
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
    finish("cid-late");
    await vi.waitFor(() => expect(killed).toEqual(["cid-late"]));
  });

  it("cancel while awaiting a human with a hung page check ends the run once, as the user", async () => {
    const { app } = await seedApplication(db);
    const { docker, killed } = makeDocker();
    const filler = scripted([{ kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: () => new Promise<boolean>(() => {}) }]);
    const { deps, close } = withBrowser(filler, docker);
    const run = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    await cancelSignal(app.id);
    await run;
    expect(close).toHaveBeenCalledTimes(1);
    expect(killed).toEqual(["cid-1"]);
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
    const events = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, app.id));
    expect(events.filter((e) => e.toStatus === "FAILED").map((e) => e.actor)).toEqual(["USER"]);
  });

  it("aborts when someone else ends the run", async () => {
    const { app } = await seedApplication(db);
    const { docker, killed } = makeDocker();
    const { filler, inStep } = hung();
    const run = processApplicationRun(job(app.id), "t", makeDeps(filler, docker));
    await inStep;
    await transitionApplication(db, {
      id: app.id, from: "RUNNING", to: "FAILED", actor: "USER", failureCode: "CANCELLED", failureReason: "Cancelled by user",
    });
    await run;
    expect(killed).toEqual(["cid-1"]);
    expect(await failedEvents(app.id)).toEqual(["RUNNING>FAILED"]);
  });

  it("shutdown with a hung run finishes within the cap", async () => {
    const { app } = await seedApplication(db);
    const { docker, killed } = makeDocker();
    const { filler, inStep } = hung();
    const deps = makeDeps(filler, docker);
    const run = processApplicationRun({ data: { applicationId: app.id, attempt: 0 }, updateData: vi.fn(async () => {}), moveToDelayed: vi.fn(async () => {}) } as never, "t", deps).catch(() => {});
    await inStep;
    abortAllRuns(deps.active);
    expect(await closeWithin([run], 3000)).toBe(true);
    expect(killed).toEqual(["cid-1"]);
    expect(await finalState(app.id)).toMatchObject({ status: "QUEUED", attemptCount: 1 });
    expect(await closeWithin([new Promise(() => {})], 50)).toBe(false);
  });
});

describe("server-side cancel fallback", () => {
  const running = async () => {
    const seeded = await seedApplication(db);
    await transitionApplication(db, { id: seeded.app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
    return seeded;
  };

  it("leaves a heartbeating worker 20 s, then fails the run itself, once", async () => {
    const { app } = await running();
    await redis.set(`applyos:run:${app.id}:heartbeat`, "1", "EX", 60);
    const t0 = Date.now();
    expect(await requestRunCancel(db, redis, app.userId, app.id, t0)).toBe(true);
    expect((await finalState(app.id)).status).toBe("RUNNING");
    expect(await enforceCancelFallback(db, redis, app.userId, app.id, t0 + CANCEL_FALLBACK_MS - 1)).toBe(true);
    expect((await finalState(app.id)).status).toBe("RUNNING");
    // A second click must not push the deadline back.
    await requestRunCancel(db, redis, app.userId, app.id, t0 + 15_000);
    await enforceCancelFallback(db, redis, app.userId, app.id, t0 + CANCEL_FALLBACK_MS);
    await enforceCancelFallback(db, redis, app.userId, app.id, t0 + CANCEL_FALLBACK_MS);
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
    expect((await eventPath(app.id)).filter((e) => e === "RUNNING>FAILED")).toHaveLength(1);
  });

  it("fails at once when no worker is heartbeating", async () => {
    const { app } = await running();
    await requestRunCancel(db, redis, app.userId, app.id);
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
  });

  it("does nothing for another user's run", async () => {
    const { app } = await running();
    const other = await seedApplication(db);
    expect(await requestRunCancel(db, redis, other.app.userId, app.id)).toBe(false);
    expect(await enforceCancelFallback(db, redis, other.app.userId, app.id)).toBe(false);
    expect((await finalState(app.id)).status).toBe("RUNNING");
  });
});

describe("rechecks while the user fills the form", () => {
  it("updates the report the panel loads, without acting on the page, and keeps it through resume", async () => {
    const { app, user } = await seedApplication(db);
    const keyring = { current: parseEeoKey("c".repeat(64)), previous: [] };
    let typed = false;
    const run = vi.fn(async function* (c: FillerContext): AsyncGenerator<StepResult> {
      c.report?.(reportEntry({ label: "Color", kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" }));
      c.report?.(reportEntry({ label: "Gender", kind: "text", required: true, outcome: "NEEDS_YOU", source: "eeo" }));
      yield { kind: "NEEDS_HUMAN", reason: "UNKNOWN_FIELD", isResolved: neverResolved };
      yield { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: neverResolved };
    });
    const recheck = vi.fn(async () => ["Color", "Gender"].map((label) => ({
      label, kind: "text", required: true, filled: typed, eeo: label === "Gender", ...(typed ? { value: "Sentinel" } : {}),
    })));
    // A page on which any call at all would be visible.
    const touched: string[] = [];
    const page = new Proxy({}, { get: (_t, prop) => (prop === "then" ? undefined : () => touched.push(String(prop))) });
    const deps: RunDeps = {
      ...makeDeps({ matches: () => true, run, recheck }, makeDocker().docker),
      connectBrowser: async () => ({ page: async () => page as never, close: async () => {} }),
      eeoKeyring: () => keyring, recheckIntervalMs: 50,
    };
    const running = processApplicationRun(job(app.id), "t", deps);
    const load = async () => {
      const report = await getRunReport(db, user.id, app.id, keyring);
      if (!report?.readable) throw new Error("no report");
      return report.view;
    };
    await waitForStatus(app.id, "AWAITING_HUMAN");
    expect((await load()).counts.needsYou).toBe(2);

    typed = true;
    await vi.waitFor(async () => expect((await load()).counts.needsYou).toBe(0), { timeout: 4000 });
    expect((await load()).filled.map((e) => [e.label, e.source, e.value])).toEqual([["Color", "you", "Sentinel"], ["Gender", "you", undefined]]);

    await sendRunSignal(redis, app.id, { kind: "RESUME", attempt: 0, actor: "USER", userId: user.id, at: new Date().toISOString() });
    await vi.waitFor(async () => expect((await finalState(app.id)).humanActionReason).toBe("FINAL_REVIEW"), { timeout: 4000 });
    expect((await load()).counts.needsYou).toBe(0);
    expect(touched).toEqual([]);
    await sendRunSignal(redis, app.id, { kind: "CANCEL", attempt: 0, actor: "USER", userId: user.id, at: new Date().toISOString() });
    await running;
  });
});

describe("resume swap during a human wait", () => {
  it("handles the signal once and stays AWAITING_HUMAN", async () => {
    const { app, user } = await seedApplication(db);
    const content = { experience: [], projects: [], skills: [], education: [] };
    const lint = { issues: [], keywords: { used: [], unused: [], missing: [] }, wordCount: 0 };
    const fileKey = `resumes/${user.id}/tailored.pdf`;
    await insertDraft(db, { userId: user.id, applicationId: app.id, content, lint, fileKey });
    const row = await getLatestTailored(db, user.id, app.id);
    if (!row) throw new Error("no draft");
    await updateTailored(db, { userId: user.id, applicationId: app.id, id: row.id, content, lint, fileKey, status: "APPROVED" });
    const replaceResume = vi.fn(async () => ({ status: "REPLACED" as const, label: "Resume" }));
    const filler = scripted([
      { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: neverResolved, replaceResume },
      { kind: "SUBMITTED" },
    ]);
    const deps = { ...makeDeps(filler, makeDocker().docker), loadResume: async () => ({ name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") }) };
    const run = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    await sendRunSignal(redis, app.id, { kind: "SWAP_RESUME", tailoredResumeId: row.id, attempt: 0, actor: "USER", at: "t" });
    await vi.waitFor(async () => expect((await getTailoringState(db, user.id, app.id))?.resumeUsed).toBe("SWAPPED"), { timeout: 8000 });
    expect((await finalState(app.id)).status).toBe("AWAITING_HUMAN");
    await sendRunSignal(redis, app.id, { kind: "RESUME", attempt: 0, actor: "USER", at: "t" });
    await run;
    expect(replaceResume).toHaveBeenCalledTimes(1);
  });
});

describe("tailor and use automatically in a run", () => {
  const file = (text: string): FileUpload => ({ name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from(text) });

  async function runWith(opts: { auto: boolean; approved?: boolean; late?: boolean; none?: boolean }) {
    const { app } = await seedApplication(db);
    await db.update(candidateProfiles).set({ baseResumeKey: "base" }).where(eq(candidateProfiles.userId, app.userId));
    const tailoring = {
      approvedResume: vi.fn(async () => (opts.approved ? file("approved") : null)),
      captured: vi.fn(async () => {}),
      autoUse: vi.fn(async () => opts.auto),
      tailorNow: vi.fn(async () => ({ kind: "TAILORED" as const, file: file("tailored") })),
      usedDefault: vi.fn(async () => {}),
    };
    let uploaded = "";
    const filler: FormFiller = {
      matches: () => true,
      run: async function* (ctx: FillerContext) {
        const upload = () => {
          ctx.profile.resumeReached = true;
          uploaded = ctx.profile.resume?.buffer.toString() ?? "";
        };
        if (!opts.late && !opts.none) await ctx.onDescription?.("description");
        upload();
        if (opts.late) await ctx.onDescription?.("description");
        yield { kind: "SUBMITTED" };
      },
    };
    await processApplicationRun(job(app.id), "t", { ...makeDeps(filler, makeDocker().docker), loadResume: async () => file("original"), tailoring });
    return { uploaded, tailoring };
  }

  it("setting off: the normal resume, and a draft queued as before", async () => {
    const { uploaded, tailoring } = await runWith({ auto: false });
    expect(uploaded).toBe("original");
    expect(tailoring.tailorNow).not.toHaveBeenCalled();
    expect(tailoring.captured).toHaveBeenCalledOnce();
  });

  it("setting on: the tailored resume is what gets uploaded", async () => {
    const { uploaded, tailoring } = await runWith({ auto: true });
    expect(uploaded).toBe("tailored");
    expect(tailoring.captured).not.toHaveBeenCalled();
    expect(tailoring.usedDefault).not.toHaveBeenCalled();
  });

  it("an approved resume wins: nothing is regenerated", async () => {
    const { uploaded, tailoring } = await runWith({ auto: true, approved: true });
    expect(uploaded).toBe("approved");
    expect(tailoring.tailorNow).not.toHaveBeenCalled();
  });

  it("a description after the upload point, or none, means the normal resume with a note", async () => {
    for (const opts of [{ late: true }, { none: true }]) {
      const { uploaded, tailoring } = await runWith({ auto: true, ...opts });
      expect(uploaded).toBe("original");
      expect(tailoring.tailorNow).not.toHaveBeenCalled();
      expect(tailoring.usedDefault).toHaveBeenCalledExactlyOnceWith(expect.any(String), expect.any(String), "NO_POSTING_BEFORE_UPLOAD");
    }
  });
});

describe("run timeline", () => {
  const filling = (): FormFiller => ({
    matches: () => true,
    async *run(c: FillerContext) {
      c.log?.("greenhouse.fields_found", { count: 2 });
      c.report?.(reportEntry({ label: "First name", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Zanzibar" }));
      c.report?.(reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "zanzibar.pdf" }));
      yield { kind: "NEEDS_HUMAN", reason: "UNKNOWN_FIELD", isResolved: neverResolved };
      yield { kind: "SUBMITTED" };
    },
  });

  it("records the steps, publishes them live and takes no screenshots by default", async () => {
    const { app } = await seedApplication(db);
    const sub = new Redis(`redis://127.0.0.1:${PORT}`);
    const messages: string[] = [];
    sub.on("message", (_c, m) => messages.push(m));
    await sub.subscribe(runStepsChannel(app.id));
    const put = vi.fn(async () => {});
    const deps = { ...makeDeps(filling(), makeDocker().docker), storage: { put, get: async () => null, delete: async () => {} } };
    const run = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    await sendRunSignal(redis, app.id, { kind: "RESUME", attempt: 0, actor: "USER", at: new Date().toISOString() });
    await run;

    const timeline = await getRunTimeline(db, app.userId, app.id);
    expect(timeline?.steps.map((s) => s.kind)).toEqual(["OPENED", "PAGE", "FIELD_FILLED", "RESUME_UPLOADED", "WAITING_FOR_YOU", "RESUMED", "SUBMITTED"]);
    expect(timeline?.counts).toEqual({ filled: 2, ai: 0, needsYou: 0, total: 2, you: 0 });
    expect(put).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(messages).toHaveLength(7));
    expect(messages.map((m) => runStepEventSchema.parse(JSON.parse(m)).seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(JSON.stringify([timeline, messages]).toLowerCase()).not.toContain("zanzibar");
    sub.disconnect();
  });

  it("with RUN_SNAPSHOTS on, keeps the handoff and confirmation pictures; a failing screenshot changes nothing", async () => {
    const { app } = await seedApplication(db);
    const put = vi.fn(async () => {});
    let shots = 0;
    const page = { screenshot: async () => { shots += 1; if (shots > 1) throw new Error("page gone"); return Buffer.from("jpg"); } };
    const deps = {
      ...makeDeps(filling(), makeDocker().docker, { RUN_SNAPSHOTS: "true" }),
      storage: { put, get: async () => null, delete: async () => {} },
      connectBrowser: async () => ({ page: async () => page as never, close: async () => {} }),
    };
    const run = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    await sendRunSignal(redis, app.id, { kind: "RESUME", attempt: 0, actor: "USER", at: new Date().toISOString() });
    await run;
    expect((await finalState(app.id)).status).toBe("SUBMITTED");
    expect(put).toHaveBeenCalledTimes(1);
    const steps = (await getRunTimeline(db, app.userId, app.id))!.steps;
    expect(steps.find((s) => s.kind === "WAITING_FOR_YOU")?.snapshotKey).toBe(`runs/${app.userId}/${app.id}/0-1.jpg`);
  });
});

describe("a finished form is never lost", () => {
  const keyring = { current: parseEeoKey("b".repeat(64)), previous: [] };
  const resume = (id: string, userId: string, attempt = 0) =>
    sendRunSignal(redis, id, { kind: "RESUME", attempt, actor: "USER", userId, at: new Date().toISOString() });
  const events = (id: string) => db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, id)).orderBy(applicationEvents.createdAt);

  it("ten 'done' taps at the final review with no confirmation: the same wait, one note, nothing fails", async () => {
    const { app, user } = await seedApplication(db);
    let shown = false;
    const filler: FormFiller = {
      matches: () => true,
      async *run() {
        yield { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: async () => shown };
        yield { kind: "SUBMITTED" };
      },
      recheck: async () => [{ label: "Why us", kind: "textarea", required: true, filled: false, eeo: false }],
    };
    const running = processApplicationRun(job(app.id), "t", { ...makeDeps(filler, makeDocker().docker), recheckIntervalMs: 60_000 });
    await waitForStatus(app.id, "AWAITING_HUMAN");
    for (let i = 0; i < 10; i++) await resume(app.id, user.id);
    await vi.waitFor(async () => expect((await getOwnedLiveSummary(db, user.id, app.id))?.humanActionDetail).toMatch(/^Not submitted yet\..*Why us/), { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 2500));
    expect((await finalState(app.id)).status).toBe("AWAITING_HUMAN");
    expect((await events(app.id)).map((e) => `${e.fromStatus}>${e.toStatus}`)).toEqual(["QUEUED>RUNNING", "RUNNING>AWAITING_HUMAN", "AWAITING_HUMAN>AWAITING_HUMAN"]);
    shown = true;
    await running;
    expect((await finalState(app.id)).status).toBe("SUBMITTED");
  });

  /** Waits at a question, lets the user type, then ends however `after` says. */
  async function typedThen(after: "throws" | "cancelled") {
    const { app, user } = await seedApplication(db);
    let typed = false;
    let looks = 0;
    const filler: FormFiller = {
      matches: () => true,
      async *run(c: FillerContext) {
        c.report?.(reportEntry({ label: "Favorite color", kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" }));
        yield { kind: "NEEDS_HUMAN", reason: "UNKNOWN_FIELD", isResolved: neverResolved };
        throw new Error("boom");
      },
      recheck: async () => {
        looks++;
        return [{ label: "Favorite color", kind: "text", required: true, filled: typed, eeo: false, ...(typed ? { value: "Teal" } : {}) }];
      },
    };
    const deps = { ...makeDeps(filler, makeDocker().docker), eeoKeyring: () => keyring, recheckIntervalMs: 50 };
    const running = processApplicationRun({ data: { applicationId: app.id, attempt: 0 }, updateData: vi.fn(async () => {}), moveToDelayed: vi.fn(async () => {}) } as never, "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    // The empty form is read once before the user types into it.
    await vi.waitFor(() => expect(looks).toBeGreaterThan(1), { timeout: 8000 });
    typed = true;
    await vi.waitFor(async () => expect((await loadPrepared(db, user.id, app.id, keyring))?.answers).toHaveLength(1), { timeout: 8000 });
    if (after === "throws") await resume(app.id, user.id);
    else await sendRunSignal(redis, app.id, { kind: "CANCEL", attempt: 0, actor: "USER", userId: user.id, at: new Date().toISOString() });
    await running.catch((e: unknown) => {
      // An automatic restart.
      if (!(e instanceof DelayedError)) throw e;
    });
    return { app, user };
  }

  it("an error after the user worked on the form starts again with their answers kept", async () => {
    const { app, user } = await typedThen("throws");
    expect(await finalState(app.id)).toMatchObject({ status: "QUEUED", attemptCount: 1 });
    expect((await loadPrepared(db, user.id, app.id, keyring))?.answers).toMatchObject([{ labelKey: "favorite color", values: ["Teal"] }]);
    expect((await listLearnedAnswers(db, user.id)).map((a) => a.values)).toEqual([["Teal"]]);
  });

  it("with Submit on record an error is still SUBMIT_UNKNOWN, never prepared", async () => {
    const { app, user } = await seedApplication(db);
    const filler: FormFiller = {
      matches: () => true,
      async *run(c: FillerContext) {
        c.report?.(reportEntry({ label: "Name", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Z" }));
        await db.insert(submissions).values({ userId: user.id, applicationId: app.id, attempt: 0, auto: false, beforeKey: "k", gateSnapshot: { reasons: [], labels: [] } });
        yield { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: neverResolved };
        throw new Error("boom");
      },
    };
    const running = processApplicationRun(job(app.id), "t", { ...makeDeps(filler, makeDocker().docker), eeoKeyring: () => keyring });
    await waitForStatus(app.id, "AWAITING_HUMAN");
    await sendRunSignal(redis, app.id, { kind: "CANCEL", attempt: 0, actor: "USER", userId: user.id, at: new Date().toISOString() });
    await running;
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN" });
    expect(await loadPrepared(db, user.id, app.id, keyring)).toBeNull();
  });

  it("a filler that gives up on a filled form leaves it prepared", async () => {
    const { app, user } = await seedApplication(db);
    const filler: FormFiller = {
      matches: () => true,
      async *run(c: FillerContext) {
        c.report?.(reportEntry({ label: "Favorite color", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Teal" }));
        yield* [] as StepResult[];
        throw new HandoffCapError("too many handoffs");
      },
    };
    await processApplicationRun(job(app.id), "t", { ...makeDeps(filler, makeDocker().docker), eeoKeyring: () => keyring });
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED" });
    expect((await loadPrepared(db, user.id, app.id, keyring))?.answers).toMatchObject([{ values: ["Teal"] }]);
  });

  it("a retry after a failed or cancelled attempt is given the answers again", async () => {
    const { app, user } = await typedThen("cancelled");
    expect(await finalState(app.id)).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
    const next = await retryApplication(db, user.id, app.id);
    let replayed: unknown;
    const filler: FormFiller = {
      matches: () => true,
      async *run(c: FillerContext) {
        replayed = c.prepared?.({ label: "Favorite color", kind: "text" })?.value;
        yield { kind: "SUBMITTED" };
      },
    };
    await processApplicationRun(job(app.id, next!.attemptCount), "t", { ...makeDeps(filler, makeDocker().docker), eeoKeyring: () => keyring });
    expect(replayed).toBe("Teal");
  });
});

describe("the verification inbox during a run", () => {
  /** One code wall with a mail request, then done. `during` runs once the wait has begun. */
  async function runCodeWall(opts: { before?: (id: string) => Promise<unknown>; during?: (id: string) => Promise<unknown> }) {
    const { app } = await seedApplication(db);
    const given: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const filler = scripted(async function* () {
      await opts.before?.(app.id);
      yield {
        kind: "NEEDS_HUMAN", reason: "LOGIN_REQUIRED", detail: CODE_MESSAGE, isResolved: neverResolved,
        mail: { want: "CODE", pageUrl: "https://acme.wd5.myworkdayjobs.com/x", give: (s) => void given.push(s.value) },
      };
      yield { kind: "SUBMITTED" };
    });
    const search = vi.fn(async (_r: unknown, signal: AbortSignal) => {
      await Promise.race([gate, new Promise((r) => signal.addEventListener("abort", r, { once: true }))]);
      return { outcome: "FOUND" as const, secret: { kind: "CODE" as const, value: "123456" } };
    });
    const deps: RunDeps = { ...makeDeps(filler, makeDocker().docker), mail: { open: async () => ({ skips: () => null, search }) } };
    const running = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    await opts.during?.(app.id);
    release();
    return { app, given, running, search };
  }
  const messages = async (id: string) =>
    (await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, id))).map((e) => e.message ?? "");

  it("still looks when the user drove the live view before this wait began", async () => {
    const { app, given, running } = await runCodeWall({ before: (id) => redis.set(controlInputKey(id), String(Date.now() - 2000)) });
    await waitForStatus(app.id, "SUBMITTED", 8000);
    await running;
    expect(given).toEqual(["123456"]);
  });

  it("leaves the code to a user who types during the wait, and says so", async () => {
    const { app, given, running } = await runCodeWall({
      during: async (id) => {
        await redis.set(controlInputKey(id), String(Date.now() + 1));
        await vi.waitFor(async () => expect((await messages(id)).some((m) => m.startsWith(MAIL_WORDS.yours))).toBe(true), { timeout: 8000 });
      },
    });
    expect(given).toEqual([]);
    await sendRunSignal(redis, app.id, { kind: "CANCEL", attempt: 0, actor: "USER", at: new Date().toISOString() });
    await running;
  });

  it("says plainly why a site's mail is not looked for", async () => {
    const { app } = await seedApplication(db);
    const search = vi.fn();
    const filler = scripted([{ kind: "NEEDS_HUMAN", reason: "LOGIN_REQUIRED", detail: CODE_MESSAGE, isResolved: neverResolved, mail: { want: "CODE", pageUrl: "https://x.fa.oraclecloud.com/x", give: () => {} } }]);
    const deps: RunDeps = { ...makeDeps(filler, makeDocker().docker), mail: { open: async () => ({ skips: () => "no_employer_name", search }) } };
    const running = processApplicationRun(job(app.id), "t", deps);
    await waitForStatus(app.id, "AWAITING_HUMAN");
    expect(await messages(app.id)).toContain(`${MAIL_WORDS.noEmployer} ${CODE_MESSAGE}`);
    expect(search).not.toHaveBeenCalled();
    await sendRunSignal(redis, app.id, { kind: "CANCEL", attempt: 0, actor: "USER", at: new Date().toISOString() });
    await running;
  });
});
