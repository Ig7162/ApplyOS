/** "One link, done" through the run processor: the ready push, SUBMIT_NOW and the fast lane (PGlite, real Redis). */
import { loadPrepared } from "@/db/prepared";
import { submitOffer } from "@/db/ready";
import { SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { fakeProof } from "@/test/proof";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { DelayedError } from "bullmq";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { retryApplication, SubmitUnknownError } from "@/db/applications";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { getProof } from "@/db/form-proofs";
import { getSubmitState } from "@/db/ready";
import { saveSubmitLock } from "@/db/submit-lock";
import { SUBMIT_LOCKED } from "@/domain/submit-lock";
import { applicationEvents, applications, submissions, users } from "@/db/schema";
import { countAutoSubmitsToday } from "@/db/submissions";
import { reportEntry } from "@/domain/fill-report";
import { controlInputKey } from "@/lib/redis";
import { LocalDiskStorage } from "@/lib/storage";
import { createRunQueue, enqueueApplicationRun, sendRunSignal } from "@/queue/enqueue";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { FormFiller, LocatorLike, PageLike, StepResult } from "../automation/types";
import type { DockerClient } from "../docker/client";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";

const keyring = { current: parseEeoKey("b".repeat(64)), previous: [] };
const PORT = 7960 + Math.floor(Math.random() * 30);
let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let dir: string;

beforeAll(async () => {
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null, retryStrategy: () => 100 });
  await redis.ping();
  ctx = await createTestDb();
  db = ctx.db;
  dir = await mkdtemp(path.join(tmpdir(), "applyos-now-"));
});
afterAll(async () => {
  redis.disconnect();
  redisProc.kill("SIGTERM");
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await db.delete(users);
});

const env = loadWorkerEnv({
  DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
  HUMAN_WAIT_TIMEOUT_MS: "3000", RUN_TIMEOUT_MS: "60000", MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000",
} as never);

const SUBMIT_SCAN = {
  hasApp: true,
  buttons: [{ selector: '[data-applyos-submit="s1"]', text: "Submit application", aria: "", full: "", submits: true, visible: true, disabled: false, scope: "app", after: true, form: 1, excluded: false }],
};

const docker: DockerClient = {
  createAndStart: async () => "cid-1",
  waitHealthy: async () => {},
  inspectRunner: async () => ({ status: "running", exitCode: null, oomKilled: false, logTail: "" }),
  runnerAddress: async () => "172.30.0.5",
  stopAndRemove: async () => {},
  forceRemove: async () => {},
  listManaged: async () => [],
};

interface Form {
  /** "code": Greenhouse answers the press by asking for the code it emailed. */
  after?: "confirm" | "nothing" | "code";
  /** The form can be looked at while the run waits. */
  watched?: boolean;
  captcha?: boolean;
  emptyRequired?: boolean;
  submittable?: boolean;
  /** The form check found a required field empty, or never ran. */
  proof?: "unproven" | "none";
}

function fakeRun(form: Form) {
  const state = { clicks: 0, claimsAtClick: -1, userPressed: false, typed: false };
  const done = () => state.typed || (state.clicks > 0 && (form.after ?? "confirm") === "confirm");
  const asksForCode = () => !state.typed && (state.userPressed || (state.clicks > 0 && form.after === "code"));
  const page = {
    url: () => `https://job-boards.greenhouse.io/acme/jobs/1${done() ? "/confirmation" : ""}`,
    content: async () => "<form></form>",
    evaluate: async (fn: { name: string }) => (fn.name === "hasSecurityCodeBoxes" ? asksForCode() : fn.name === "hasValidationErrors" ? false : fn.name === "visibleChallenge" ? true : fn.name === "scanSubmitButtons" ? SUBMIT_SCAN : undefined),
    screenshot: async () => Buffer.from("jpeg"),
    locator: (selector: string) => {
      const captcha = form.captcha === true && /captcha|challenges/.test(selector);
      const submit = selector.includes("data-applyos-submit");
      return {
        count: async () => (captcha ? 1 : 0),
        nth: () => ({ allTextContents: async () => [], getAttribute: async () => null }),
        click: async () => {
          if (!submit) return;
          state.claimsAtClick = (await db.select().from(submissions)).length;
          state.clicks += 1;
        },
      } as unknown as LocatorLike;
    },
  } as unknown as PageLike;
  const filler: FormFiller = {
    matches: () => true,
    ...(form.watched
      ? { recheck: async () => [{ label: "Security code", kind: "text", required: true, filled: true, eeo: false, value: "AB12CD34" }] }
      : {}),
    async *run(c): AsyncGenerator<StepResult> {
      c.report?.(reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile" }));
      yield {
        kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", ...(form.proof === "none" ? {} : { proof: fakeProof(() => form.proof !== "unproven") }), isResolved: async (p) => p.url().endsWith("/confirmation"),
        ...(form.submittable === false ? {} : {
          submit: {
            ats: "greenhouse" as const,
            recheck: async () => [
              { label: "Resume", kind: "file", required: true, filled: true, eeo: false },
              ...(form.emptyRequired ? [{ label: "Why us?", kind: "text", required: true, filled: false, eeo: false }] : []),
            ],
          },
        }),
      };
      yield { kind: "SUBMITTED" };
    },
  };
  return { page, filler, state };
}

const waitFor = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out");
};

async function start(form: Form = {}, app: Partial<typeof applications.$inferInsert> = {}) {
  const seeded = await seedApplication(db, app);
  const f = fakeRun(form);
  const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
  const deps: RunDeps = {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker, env, seccompProfileJson: "{}", filler: f.filler, storage: new LocalDiskStorage(dir), confirmTimeoutMs: 1000, quietWaitMs: 0,
    loadResume: async () => null, connectBrowser: async () => ({ page: async () => f.page, close: async () => {} }),
    log: pino({ level: "silent" }), active: new Map(), push, recheckIntervalMs: 50, eeoKeyring: () => keyring,
  };
  const done = processApplicationRun({ data: { applicationId: seeded.app.id, attempt: 0 } } as never, undefined, deps);
  const load = async () => (await db.select().from(applications).where(eq(applications.id, seeded.app.id)))[0]!;
  await waitFor(async () => (await load()).status === "AWAITING_HUMAN");
  const tap = (userId = seeded.user.id, at = new Date().toISOString()) =>
    sendRunSignal(redis, seeded.app.id, { kind: "SUBMIT_NOW", attempt: 0, actor: "USER", userId, at });
  const state = () => getSubmitState(db, seeded.user.id, seeded.app.id);
  return { ...seeded, ...f, state_: f.state, deps, done, load, tap, state, push };
}
const rows = () => db.select().from(submissions);

describe("the ready push", () => {
  it.each([[true, { urgent: true }], [false, {}]])("fast lane %s", async (fastLane, extra) => {
    const r = await start({}, { fastLane });
    expect(r.push.mock.calls[0]).toEqual([
      r.user.id,
      { title: "Acme is ready — tap to review", body: "Engineer", url: `/applications/${r.app.id}/ready`, ...extra },
    ]);
    expect(await r.state()).toMatchObject({ canSubmit: true, pressed: false, note: null });
    await r.done;
  });
});

describe("without a proof of the filled form", () => {
  it.each(["unproven", "none"] as const)("%s: never called ready, and Submit is refused", async (proof) => {
    const r = await start({ proof });
    const sent = JSON.stringify(r.push.mock.calls);
    expect(sent).toContain("filled, not checked yet");
    expect(sent.replace(/\/ready"/g, "")).not.toMatch(/ready/i);
    expect((await getProof(db, r.user.id, r.app.id))?.proven).toBe(false);
    expect((await getOwnedLiveSummary(db, r.user.id, r.app.id))?.humanActionDetail).toMatch(proof === "none" ? /Couldn't double-check this form/ : /Resume/);
    await r.tap();
    await waitFor(async () => (await r.state())?.note != null);
    expect((await r.state())?.note).toMatchObject({ result: "BLOCKED" });
    await r.done;
    expect(r.page.url()).not.toContain("confirmation");
    expect(await rows()).toEqual([]);
  });

  it("a proven form is stored for this attempt", async () => {
    const r = await start();
    expect(await getProof(db, r.user.id, r.app.id)).toMatchObject({ proven: true, attempt: 0 });
    await r.done;
  });
});

describe("SUBMIT_NOW", () => {
  it("presses nothing while the submit lock is on, even for a tap that reached the run", async () => {
    const r = await start();
    await saveSubmitLock(db, r.user.id, true);
    expect(submitOffer((await r.state())!, null)).toEqual({ offer: false, why: SUBMIT_LOCKED });
    await r.tap();
    await waitFor(async () => (await r.state())?.note != null);
    expect((await r.state())?.note).toMatchObject({ result: "BLOCKED", reasons: [SUBMIT_LOCKED] });
    await r.done;
    expect(r.state_.clicks).toBe(0);
    expect((await rows()).filter((x) => x.applicationId === r.app.id)).toEqual([]);
    expect((await r.load()).status).not.toBe("SUBMITTED");
  });

  it("claims before the click, presses once and records the user as the source, with auto-submit off", async () => {
    const r = await start();
    await r.tap();
    await r.tap();
    await r.done;
    expect((await r.load()).status).toBe("SUBMITTED");
    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ auto: false, applicationId: r.app.id });
    expect(row!.submittedAt).not.toBeNull();
    expect(row!.beforeKey).toBeTruthy();
    expect(row!.afterKey).toBeTruthy();
    expect(await countAutoSubmitsToday(db, r.user.id)).toBe(0);
    const events = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, r.app.id));
    expect(events.find((e) => e.toStatus === "SUBMITTED")).toMatchObject({ actor: "USER", message: "Submitted by you from the ready page" });
  });

  it.each([
    ["a CAPTCHA", { captcha: true }, /CAPTCHA/],
    ["an empty required field", { emptyRequired: true }, /Why us\?/],
  ])("refuses on %s and clicks nothing", async (_name, form, why) => {
    const r = await start(form);
    await r.tap();
    await waitFor(async () => (await r.state())?.note != null);
    expect((await r.state())?.note).toMatchObject({ result: "BLOCKED", reasons: [expect.stringMatching(why)] });
    await r.done;
    expect(r.page.url()).not.toContain("confirmation");
    expect(await rows()).toEqual([]);
  });

  it("does nothing for someone else's tap, or while the user is using the live view", async () => {
    const r = await start();
    await r.tap("00000000-0000-4000-8000-000000000000");
    await redis.set(controlInputKey(r.app.id), String(Date.now()), "PX", 5000);
    await r.tap();
    await waitFor(async () => (await r.state())?.note != null);
    expect((await r.state())?.note?.reasons[0]).toMatch(/live view/);
    await r.done;
    expect(await rows()).toEqual([]);
  });

  it("waits out the input from just before the tap released control, then submits", async () => {
    const r = await start();
    r.deps.quietWaitMs = 5000;
    // Stored 14 s ago: still "recent" for about one more second.
    await redis.set(controlInputKey(r.app.id), String(Date.now() - 14_000), "PX", 5000);
    await r.tap();
    await r.done;
    expect((await r.load()).status).toBe("SUBMITTED");
    expect(await rows()).toHaveLength(1);
  });

  it("ends as SUBMIT_UNKNOWN after an unconfirmed press, with no second click and no plain retry", async () => {
    const r = await start({ after: "nothing" });
    await r.tap();
    await waitFor(async () => (await r.state())?.note != null);
    expect(await r.state()).toMatchObject({ status: "AWAITING_HUMAN", pressed: true, note: { result: "UNCONFIRMED" } });
    await r.tap();
    await r.done;
    expect(r.page.url()).not.toContain("confirmation");
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]?.submittedAt).toBeNull();
    expect(await r.load()).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN" });
    await expect(retryApplication(db, r.user.id, r.app.id)).rejects.toBeInstanceOf(SubmitUnknownError);
  });

  it("is not offered when the form has no submit target", async () => {
    const r = await start({ submittable: false });
    expect((await r.state())?.canSubmit).toBe(false);
    await r.tap();
    await r.done;
    expect(await rows()).toEqual([]);
  });
});

describe("Greenhouse's emailed security code", () => {
  const pushed = (r: { push: ReturnType<typeof vi.fn> }) => JSON.stringify(r.push.mock.calls);

  it("after a tap: says so, offers no Submit, never presses again, and ends when the user sends it", async () => {
    const r = await start({ after: "code" });
    await r.tap();
    await waitFor(async () => (await r.state())?.securityCode === true && (await r.state())?.note != null);
    expect((await r.state())?.note).toMatchObject({ result: "UNCONFIRMED", reasons: [SECURITY_CODE_MESSAGE] });
    expect((await getOwnedLiveSummary(db, r.user.id, r.app.id))?.humanActionDetail).toBe(SECURITY_CODE_MESSAGE);
    expect(submitOffer((await r.state())!, null)).toEqual({ offer: false, why: SECURITY_CODE_MESSAGE });
    await waitFor(async () => pushed(r).includes(SECURITY_CODE_MESSAGE));
    await r.tap();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(r.state_.clicks).toBe(1);
    expect(await rows()).toHaveLength(1);
    r.state_.typed = true;
    await r.done;
    expect((await r.load()).status).toBe("SUBMITTED");
  });

  it("after the user's own press: noticed while they drive, and nothing of the code is kept", async () => {
    const r = await start({ watched: true });
    r.state_.userPressed = true;
    await waitFor(async () => (await r.state())?.securityCode === true);
    expect((await getOwnedLiveSummary(db, r.user.id, r.app.id))?.humanActionDetail).toBe(SECURITY_CODE_MESSAGE);
    await waitFor(async () => pushed(r).includes(SECURITY_CODE_MESSAGE));
    await r.tap();
    await waitFor(async () => (await r.state())?.note != null);
    expect((await r.state())?.note).toMatchObject({ result: "BLOCKED", reasons: [SECURITY_CODE_MESSAGE] });
    await r.done;
    expect(r.state_.clicks).toBe(0);
    expect(await rows()).toEqual([]);
    expect(JSON.stringify(await loadPrepared(db, r.user.id, r.app.id, keyring))).not.toContain("AB12CD34");
    expect(JSON.stringify(await db.select().from(applicationEvents))).not.toContain("AB12CD34");
  });
});

describe("fast lane claim", () => {
  it("is ahead of earlier normal jobs in the queue itself, under the application id", async () => {
    const queue = createRunQueue(redis);
    const first = await seedApplication(db);
    const fast = await seedApplication(db, { fastLane: true });
    await enqueueApplicationRun(queue, db, first.app.id, 0);
    await enqueueApplicationRun(queue, db, fast.app.id, 0);
    expect((await queue.getPrioritized()).map((j) => j.id)).toEqual([fast.app.id, first.app.id]);
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it("a normal run leaves the runner to a queued fast one", async () => {
    await seedApplication(db, { fastLane: true });
    const normal = await seedApplication(db);
    const moveToDelayed = vi.fn(async () => {});
    const deps = { db, docker, env, log: pino({ level: "silent" }) } as unknown as RunDeps;
    await expect(
      processApplicationRun({ data: { applicationId: normal.app.id, attempt: 0 }, moveToDelayed } as never, "t", deps),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(moveToDelayed).toHaveBeenCalledOnce();
  });
});
