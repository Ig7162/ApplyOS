import { SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import { fakeProof } from "@/test/proof";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { transitionApplication } from "@/db/application-transitions";
import { retryApplication, SubmitUnknownError } from "@/db/applications";
import { applicationEvents, applications, submissions } from "@/db/schema";
import { saveSubmitLock } from "@/db/submit-lock";
import {
  claimSubmit, countAutoSubmitsToday, deleteOldScreenshots, getAutoSubmitSettings, listSubmissions, recordSubmitOutcome, saveAutoSubmitSettings,
} from "@/db/submissions";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import type { AutoSubmitSettings } from "@/domain/auto-submit-gate";
import { reportEntry } from "@/domain/fill-report";
import { LocalDiskStorage, signStorageKey, storageKeyOwner, verifyStorageToken } from "@/lib/storage";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { AiRuntime } from "../ai/session";
import { confirmationShown } from "../automation/greenhouse-filler";
import type { FormFiller, LocatorLike, PageLike, StepResult } from "../automation/types";
import type { DockerClient, ManagedContainer } from "../docker/client";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";
import { runReconcile } from "./reconcile-run";
import { decideStartupRecovery, recoverLostRuns } from "./recover-startup";

const PORT = 6800 + Math.floor(Math.random() * 400);
let redisProc: ChildProcess;
let redis: Redis;
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let dir: string;
let storage: LocalDiskStorage;

beforeAll(async () => {
  redisProc = spawn("redis-server", ["--port", String(PORT), "--save", "", "--appendonly", "no"], { stdio: "ignore" });
  redis = new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null, retryStrategy: () => 100 });
  await redis.ping();
  ctx = await createTestDb();
  db = ctx.db;
  dir = await mkdtemp(path.join(tmpdir(), "applyos-submit-"));
  storage = new LocalDiskStorage(dir);
});
afterAll(async () => {
  redis.disconnect();
  redisProc.kill("SIGTERM");
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

const env = loadWorkerEnv({
  DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
  HUMAN_WAIT_TIMEOUT_MS: "400", RUN_TIMEOUT_MS: "60000", MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000",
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
  listManaged: async (): Promise<ManagedContainer[]> => [],
};

/** "swap…": the one click replaces the page, so it and the reads right after it lose their context. */
type AfterClick = "code" | "confirm" | "captcha" | "nothing" | "swap-confirm" | "swap-nothing";
const LOST = "Execution context was destroyed, most likely because of a navigation";

function fakePage(after: AfterClick) {
  const state = { clicks: 0, lost: 0 };
  const page = {
    url: () => (state.clicks > 0 && after === "confirm" ? "https://job-boards.greenhouse.io/acme/jobs/1/confirmation" : "https://job-boards.greenhouse.io/acme/jobs/1"),
    content: async () => {
      if (state.lost > 0 && state.lost-- > 0) throw new Error(LOST);
      return state.clicks > 0 && after === "swap-confirm" ? "Thank you for applying" : "<form></form>";
    },
    waitForLoadState: async () => {},
    evaluate: async (fn: { name: string }) => (fn.name === "hasSecurityCodeBoxes" ? after === "code" && state.clicks > 0 : fn.name === "hasValidationErrors" ? false : fn.name === "visibleChallenge" ? true : fn.name === "scanSubmitButtons" ? SUBMIT_SCAN : undefined),
    screenshot: async () => Buffer.from("jpeg"),
    locator: (selector: string) => {
      const captcha = state.clicks > 0 && after === "captcha" && /captcha|challenges/.test(selector);
      const submit = selector.includes("data-applyos-submit");
      return {
        count: async () => (captcha ? 1 : 0),
        nth: () => ({ allTextContents: async () => [], getAttribute: async () => null }),
        click: async () => {
          if (!submit) return;
          state.clicks += 1;
          if (!after.startsWith("swap")) return;
          state.lost = 2;
          throw new Error(LOST);
        },
      } as unknown as LocatorLike;
    },
  } as unknown as PageLike;
  return { page, state };
}

const confirmed = async (p: PageLike) => p.url().endsWith("/confirmation") || (await confirmationShown(p));

const filler: FormFiller = {
  matches: () => true,
  async *run(c): AsyncGenerator<StepResult> {
    c.report?.(reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile" }));
    yield {
      kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", proof: fakeProof(), isResolved: confirmed, detail: "Review it.",
      submit: { ats: "greenhouse", recheck: async () => [{ label: "Resume", kind: "file", required: true, filled: true, eeo: false }] },
    };
    yield { kind: "SUBMITTED" };
  },
};

const ai: AiRuntime = {
  createSession: (_u, context, facts) => ({
    context, facts,
    usage: () => ({ calls: 0, byProvider: {} }),
    ask: async () => ({ ok: true, text: '{"ok":true,"problems":[]}', provider: "groq" }),
  }),
};

async function run(after: AfterClick, settings: Partial<AutoSubmitSettings> | null = {}, tailoring?: RunDeps["tailoring"], locked = false, approved = false) {
  const seeded = await seedApplication(db);
  if (settings) await saveAutoSubmitSettings(db, seeded.user.id, { enabled: true, dailyCap: 10, allowAiEssays: true, blockedCompanies: [], ...settings });
  if (locked) await saveSubmitLock(db, seeded.user.id, true);
  if (approved) await db.update(applications).set({ approvedAt: new Date() }).where(eq(applications.id, seeded.app.id));
  const f = fakePage(after);
  const deps: RunDeps = {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker, env, seccompProfileJson: "{}", filler, ai, storage, confirmTimeoutMs: 1000, loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => f.page, close: async () => {} }),
    log: pino({ level: "silent" }), active: new Map(), ...(tailoring ? { tailoring } : {}),
  };
  await processApplicationRun({ data: { applicationId: seeded.app.id, attempt: 0 } } as never, undefined, deps);
  const [app] = await db.select().from(applications).where(eq(applications.id, seeded.app.id));
  const events = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, seeded.app.id));
  const rows = await db.select().from(submissions).where(eq(submissions.applicationId, seeded.app.id));
  return { ...seeded, after: app!, events, rows, clicks: f.state.clicks };
}

const handoffMessage = (events: Array<{ toStatus: string; message: string | null }>) => events.find((e) => e.toStatus === "AWAITING_HUMAN")?.message;

describe("a run at the page to review", () => {
  it("with automatic submission on and the submit lock on, presses nothing", async () => {
    const r = await run("confirm", {}, undefined, true);
    expect(r.clicks).toBe(0);
    expect(r.rows).toEqual([]);
    expect(r.after.failureCode).toBe("PREPARED");
  });

  it.each([["no settings row", null], ["the setting off", { enabled: false }]])("with %s hands off exactly as before", async (_n, settings) => {
    const r = await run("confirm", settings);
    expect(r.clicks).toBe(0);
    expect(handoffMessage(r.events)).toBe("Review it.");
    expect(r.rows).toEqual([]);
    expect(r.after.failureCode).toBe("PREPARED");
  });

  it("submits once and records it when the site confirms", async () => {
    const r = await run("confirm");
    expect(r.clicks).toBe(1);
    expect(r.after.status).toBe("SUBMITTED");
    expect(r.events.find((e) => e.toStatus === "SUBMITTED")?.message).toBe("Submitted automatically");
    expect(handoffMessage(r.events)).toBeUndefined();
    expect(r.rows).toHaveLength(1);
    const [row] = r.rows;
    expect(row).toMatchObject({ auto: true, attempt: 0, gateSnapshot: { reasons: [], labels: ["Resume"] } });
    expect(row!.submittedAt).not.toBeNull();
    for (const key of [row!.beforeKey!, row!.afterKey!]) {
      expect(storageKeyOwner(key)).toBe(r.user.id);
      expect(verifyStorageToken("s", signStorageKey("s", key, 60))).toBe(key);
      expect(await storage.get(key)).not.toBeNull();
    }
    expect((await listSubmissions(db, "00000000-0000-0000-0000-000000000000", [r.app.id])).size).toBe(0);
  });

  it.each([["captcha", /CAPTCHA/], ["nothing", /no confirmation/]] as const)("hands off without a second click after %s", async (after, why) => {
    const r = await run(after);
    expect(r.clicks).toBe(1);
    expect(handoffMessage(r.events)).toMatch(/Tried to submit automatically but the site needs you/);
    expect(handoffMessage(r.events)).toMatch(why);
    expect(r.rows[0]?.submittedAt).toBeNull();
    // The wait timed out: recorded as possibly submitted, never re-queued.
    expect(r.after).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN", failureReason: SUBMIT_UNKNOWN_MESSAGE });
  });

  it("says the site wants its emailed code, and nothing else", async () => {
    const r = await run("code");
    expect(r.clicks).toBe(1);
    expect(handoffMessage(r.events)).toBe(SECURITY_CODE_MESSAGE);
    expect(r.events.find((e) => e.toStatus === "AWAITING_HUMAN")?.metadata).toEqual({ securityCode: true });
    expect(r.after).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN" });
  });

  it("a page lost to the one click is waited for, not clicked again", async () => {
    const done = await run("swap-confirm");
    expect(done.clicks).toBe(1);
    expect(done.after.status).toBe("SUBMITTED");
    const unsure = await run("swap-nothing");
    expect(unsure.clicks).toBe(1);
    expect(handoffMessage(unsure.events)).toMatch(/Tried to submit automatically/);
    expect(unsure.after).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN" });
  });

  it("does not submit over a tailored resume it cannot vouch for", async () => {
    const tailored = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("t") };
    // No approved row can be read for it, so it is held (fail closed) and parked for the user.
    const r = await run("confirm", {}, {
      approvedResume: async () => tailored, captured: async () => {}, autoUse: async () => true,
      tailorNow: async () => ({ kind: "TAILORED", file: tailored }), usedDefault: async () => {},
    });
    expect(r.clicks).toBe(0);
    expect(r.after.failureCode).toBe("PREPARED");
  });

  it("says why it was not submitted", async () => {
    const r = await run("confirm", { blockedCompanies: ["Acme"] });
    expect(r.clicks).toBe(0);
    expect(handoffMessage(r.events)).toBe("Not submitted automatically: This company is on your blocked list. Review it.");
  });
});

describe("after Looks good", () => {
  it("never submits by itself, though the same form would be submitted without it", async () => {
    expect((await run("confirm")).clicks).toBe(1);
    const r = await run("confirm", {}, undefined, false, true);
    expect(r.clicks).toBe(0);
    expect(r.rows).toEqual([]);
    expect(r.after.status).not.toBe("SUBMITTED");
    expect(handoffMessage(r.events)).toContain("submitting it is yours");
  });
});

/** A RUNNING application (with a claim unless `press` is null), as left by a crash. */
async function crashed(press: "unconfirmed" | "confirmed" | null) {
  const seeded = await seedApplication(db);
  await saveAutoSubmitSettings(db, seeded.user.id, { enabled: true, dailyCap: 1, allowAiEssays: true, blockedCompanies: [] });
  await transitionApplication(db, { id: seeded.app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  if (press) {
    const claim = await claimSubmit(db, { userId: seeded.user.id, applicationId: seeded.app.id, attempt: 0, beforeKey: "k", gate: { reasons: [], labels: [] } });
    if (!claim.ok) throw new Error("claim refused");
    if (press === "confirmed") await recordSubmitOutcome(db, seeded.user.id, claim.id, { confirmed: true, afterKey: null });
  }
  return seeded;
}
const load = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;
const recoverDeps = () => ({ db, redis, docker, workerHostId: "h", enqueue: vi.fn(async () => {}), log: pino({ level: "silent" }) });

describe("the claim", () => {
  it("is refused while the submit lock is on, for the user's tap and for automatic submission", async () => {
    const a = await crashed(null);
    const claim = { userId: a.user.id, applicationId: a.app.id, attempt: 0, beforeKey: "k", gate: { reasons: [], labels: [] } };
    await saveSubmitLock(db, a.user.id, true);
    expect(await claimSubmit(db, claim)).toEqual({ ok: false, why: "locked" });
    await transitionApplication(db, { id: a.app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "FINAL_REVIEW" });
    expect(await claimSubmit(db, { ...claim, source: "USER" })).toEqual({ ok: false, why: "locked" });
    await saveSubmitLock(db, a.user.id, false);
    expect(await claimSubmit(db, { ...claim, source: "USER" })).toMatchObject({ ok: true });
  });

  it("counts toward the daily cap and is once per application", async () => {
    const a = await crashed("unconfirmed");
    expect(await countAutoSubmitsToday(db, a.user.id)).toBe(1);
    expect(await countAutoSubmitsToday(db, a.user.id, new Date(Date.now() + 86_400_000))).toBe(0);
    const claim = { userId: a.user.id, applicationId: a.app.id, attempt: 0, beforeKey: "k", gate: { reasons: [], labels: [] } };
    expect(await claimSubmit(db, claim)).toEqual({ ok: false, why: "cap" });
    await saveAutoSubmitSettings(db, a.user.id, { enabled: true, dailyCap: 5, allowAiEssays: true, blockedCompanies: [] });
    expect(await claimSubmit(db, claim)).toEqual({ ok: false, why: "already" });
    expect(await claimSubmit(db, { ...claim, attempt: 3 })).toEqual({ ok: false, why: "gone" });
    await saveAutoSubmitSettings(db, a.user.id, { ...(await getAutoSubmitSettings(db, a.user.id)), enabled: false });
    expect(await claimSubmit(db, claim)).toEqual({ ok: false, why: "off" });
  });
});

describe("after a crash", () => {
  it("startup recovery re-queues only a run that never pressed Submit", async () => {
    const safe = await crashed(null);
    const unknown = await crashed("unconfirmed");
    const done = await crashed("confirmed");
    const deps = recoverDeps();
    const ids = [safe.app.id, unknown.app.id, done.app.id];
    await recoverLostRuns(deps, async (a) => ids.includes(a.id));
    expect(await load(safe.app.id)).toMatchObject({ status: "QUEUED" });
    expect(await load(unknown.app.id)).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN" });
    expect(await load(done.app.id)).toMatchObject({ status: "SUBMITTED" });
    expect(deps.enqueue).toHaveBeenCalledTimes(1);
    expect(deps.enqueue).toHaveBeenCalledWith(safe.app.id, 1, 15_000);
  });

  it("decides the same, also after a first re-queue or while awaiting a human", () => {
    const apps = [{ id: "a", status: "RUNNING" as const, attemptCount: 0 }, { id: "b", status: "AWAITING_HUMAN" as const, attemptCount: 0 }];
    expect(decideStartupRecovery([], apps, new Map(), new Map([["a", false], ["b", false]])).map((x) => x.kind)).toEqual(["FAIL", "FAIL"]);
  });

  it("the reaper marks it unknown (or submitted) and never re-queues it", async () => {
    const unknown = await crashed("unconfirmed");
    const done = await crashed("confirmed");
    const enqueue = vi.fn();
    const runQueue = { getJob: async () => ({}), add: enqueue } as never;
    await runReconcile({ db, redis, runQueue, docker, env, log: pino({ level: "silent" }) }, new Date(Date.now() + 3_600_000));
    expect(await load(unknown.app.id)).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN", failureReason: SUBMIT_UNKNOWN_MESSAGE });
    expect(await load(done.app.id)).toMatchObject({ status: "SUBMITTED" });
  });

  it("only the user can queue it again, after saying they checked", async () => {
    const a = await crashed("unconfirmed");
    await transitionApplication(db, { id: a.app.id, from: "RUNNING", to: "FAILED", actor: "SYSTEM", failureCode: "WORKER_SHUTDOWN", failureReason: "x" });
    expect((await load(a.app.id)).failureCode).toBe("SUBMIT_UNKNOWN");
    await expect(transitionApplication(db, { id: a.app.id, from: "FAILED", to: "QUEUED", actor: "SYSTEM" })).rejects.toThrow();
    expect((await load(a.app.id)).status).toBe("FAILED");
    await expect(retryApplication(db, a.user.id, a.app.id)).rejects.toBeInstanceOf(SubmitUnknownError);
    await retryApplication(db, a.user.id, a.app.id, { checkedNotSubmitted: true });
    expect(await load(a.app.id)).toMatchObject({ status: "QUEUED", attemptCount: 1 });
  });

  it("drops screenshots after 90 days but keeps the marker", async () => {
    const a = await crashed("unconfirmed");
    const remove = vi.fn(async () => {});
    const mine = and(eq(submissions.applicationId, a.app.id), eq(submissions.userId, a.user.id));
    await deleteOldScreenshots(db, remove, new Date(Date.now() + 89 * 86_400_000));
    expect((await db.select().from(submissions).where(mine))[0]?.beforeKey).toBe("k");
    await deleteOldScreenshots(db, remove, new Date(Date.now() + 91 * 86_400_000));
    expect((await db.select().from(submissions).where(mine))[0]?.beforeKey).toBeNull();
    expect(remove).toHaveBeenCalledWith("k");
  });
});
