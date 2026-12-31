import { fakeProof } from "@/test/proof";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DelayedError } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { approvePrepared } from "@/db/approve";
import { listNotifications } from "@/db/feed";
import { listPrepared, loadPrepared, resumePrepared } from "@/db/prepared";
import { getRunReport } from "@/db/run-reports";
import { applications, candidateProfiles, preparedApplications, submissions } from "@/db/schema";
import { saveAutoSubmitSettings } from "@/db/submissions";
import { attachedResume } from "@/domain/answer-source";
import { allEntries, reportEntry } from "@/domain/fill-report";
import type { RecheckField } from "@/domain/fill-recheck";
import { MAIL_WORDS } from "@/domain/verification-mail";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { LocalDiskStorage } from "@/lib/storage";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { FillerContext, FormFiller, StepResult } from "../automation/types";
import type { DockerClient } from "../docker/client";
import { loadWorkerEnv } from "../env";
import { processApplicationRun, type RunDeps } from "./application-run";

const PORT = 7300 + Math.floor(Math.random() * 400);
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
  dir = await mkdtemp(path.join(tmpdir(), "applyos-prepared-"));
});
afterAll(async () => {
  redis.disconnect();
  redisProc.kill("SIGTERM");
  await ctx.close();
  await rm(dir, { recursive: true, force: true });
});

const keyring = { current: parseEeoKey("b".repeat(64)), previous: [] };
const baseEnv = {
  DATABASE_URL: "postgres://x", REDIS_URL: `redis://127.0.0.1:${PORT}`, RUNNER_SECRET_KEY: "k".repeat(32),
  HUMAN_WAIT_TIMEOUT_MS: "300", RUN_TIMEOUT_MS: "60000", MAX_ACTIVE_RUNS: "1000", MAX_RUNNERS: "1000",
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

/** A one-page form: a question only the user (or a parked answer) can fill, then the page to review. */
function form(typed: Record<string, string> = {}) {
  const values: Record<string, string> = { ...typed };
  const seen: { prepared: unknown[] } = { prepared: [] };
  const fields = (): RecheckField[] => [
    { label: "City", kind: "text", required: true, filled: true, eeo: false, value: "Raleigh" },
    { label: "Team", kind: "select", required: true, filled: values.Team !== undefined, eeo: false, options: ["Platform", "Growth"], ...(values.Team ? { value: values.Team } : {}) },
  ];
  const filler: FormFiller = {
    matches: () => true,
    recheck: async () => fields(),
    async *run(c: FillerContext): AsyncGenerator<StepResult> {
      const hit = c.prepared?.({ label: "Team", kind: "select", options: ["Platform", "Growth"] });
      seen.prepared.push(hit?.value);
      if (typeof hit?.value === "string") values.Team = hit.value;
      c.report?.(reportEntry({ label: "City", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Raleigh" }));
      c.report?.(reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile" }));
      c.report?.(reportEntry({
        label: "Team", kind: "select", required: true,
        ...(hit ? { outcome: "FILLED" as const, source: "past_answer" as const, value: hit.value } : { outcome: "NEEDS_YOU" as const, source: "none" as const }),
      }));
      yield {
        kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", proof: fakeProof(), isResolved: async () => false,
        submit: { ats: "greenhouse", recheck: async () => fields() },
      };
    },
  };
  return { filler, seen };
}

function deps(filler: FormFiller, env: Record<string, string> = {}, over: Partial<RunDeps> = {}): RunDeps {
  return {
    db, redis, createBlockingRedis: () => new Redis(`redis://127.0.0.1:${PORT}`, { maxRetriesPerRequest: null }),
    docker, env: loadWorkerEnv({ ...baseEnv, ...env } as never), seccompProfileJson: "{}", filler, loadResume: async () => null,
    connectBrowser: async () => ({ page: async () => ({ url: () => "http://x", evaluate: async () => false, locator: () => ({ count: async () => 0 }) }) as never, close: async () => {} }),
    log: pino({ level: "silent" }), active: new Map(), eeoKeyring: () => keyring, recheckIntervalMs: 50, ...over,
  };
}
const run = (id: string, d: RunDeps, attempt = 0) =>
  processApplicationRun({ data: { applicationId: id, attempt }, moveToDelayed: vi.fn(async () => {}) } as never, "t", d);
const app = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0]!;

describe("parking and reopening", () => {
  it("parks on timeout, then reopens with the saved answers and waits at review", async () => {
    const { app: a, user } = await seedApplication(db);
    await run(a.id, deps(form({ Team: "Growth" }).filler));

    expect(await app(a.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", containerId: null });
    const kept = await loadPrepared(db, user.id, a.id, keyring);
    expect(kept?.answers).toEqual(expect.arrayContaining([expect.objectContaining({ labelKey: "team", values: ["Growth"] })]));
    expect(kept).toMatchObject({ humanTouched: true, autoEligible: false });
    expect((await listNotifications(db, user.id)).items).toMatchObject([{ kind: "prepared" }]);

    await resumePrepared(db, user.id, a.id);
    const again = form();
    const second = run(a.id, deps(again.filler, { HUMAN_WAIT_TIMEOUT_MS: "3000" }), 1);
    await vi.waitFor(async () => expect((await app(a.id)).status).toBe("AWAITING_HUMAN"), { timeout: 5000 });
    expect(again.seen.prepared).toEqual(["Growth"]);
    const report = await getRunReport(db, user.id, a.id, keyring);
    expect(report?.readable && report.view.filled.find((e) => e.label === "Team")).toMatchObject({ source: "you", value: "Growth" });
    await second;
    expect((await app(a.id)).failureCode).toBe("PREPARED");
  });

  it("tells the phone: ready at the handoff, and no second push for parking it", async () => {
    const { app: a, user } = await seedApplication(db);
    const push = vi.fn<NonNullable<RunDeps["push"]>>(async () => ({ sent: 1, removed: 0, failed: 0 }));
    await run(a.id, deps(form({ Team: "Growth" }).filler, {}, { push }));
    expect(push.mock.calls).toEqual([
      [user.id, { title: "Acme is ready — tap to review", body: "Engineer", url: `/applications/${a.id}/ready` }],
    ]);
  });

  it("keeps what a stop with no field named was about", async () => {
    const { app: a, user } = await seedApplication(db);
    const detail = "The page shows an error under Cover note.";
    const filler: FormFiller = {
      matches: () => true,
      async *run(c: FillerContext): AsyncGenerator<StepResult> {
        c.report?.(reportEntry({ label: "City", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Raleigh" }));
        yield { kind: "NEEDS_HUMAN", reason: "UNKNOWN_FIELD", detail, isResolved: async () => false };
      },
    };
    await run(a.id, deps(filler));
    expect(await listPrepared(db, user.id)).toMatchObject([{ needs: [], notes: [detail] }]);
  });

  it("fills an approved form again, says it is ready, and saves it again when nobody comes", async () => {
    const { app: a, user } = await seedApplication(db);
    const push = vi.fn<NonNullable<RunDeps["push"]>>(async () => ({ sent: 1, removed: 0, failed: 0 }));
    await run(a.id, deps(form({ Team: "Growth" }).filler));
    expect((await app(a.id)).failureCode).toBe("PREPARED");
    const shown = await getRunReport(db, user.id, a.id, keyring);
    expect(await approvePrepared(db, user.id, a.id, shown!.savedAt, keyring)).toMatchObject({ ok: true });

    await run(a.id, deps(form().filler, {}, { push }), 1);
    expect(await app(a.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", submittedAt: null });
    expect(await db.select().from(submissions).where(eq(submissions.applicationId, a.id))).toEqual([]);
    expect(push.mock.calls.map(([, m]) => m.title)).toEqual(["Acme: ready to submit"]);
  });

  it("records which resume file went up, for the link on the review page", async () => {
    const { app: a, user } = await seedApplication(db);
    const key = `resumes/${user.id}/11111111-1111-4111-8111-111111111111.pdf`;
    await db.update(candidateProfiles).set({ baseResumeKey: key }).where(eq(candidateProfiles.userId, user.id));
    const filler: FormFiller = {
      matches: () => true,
      async *run(c: FillerContext): AsyncGenerator<StepResult> {
        // As every adapter reports an upload.
        c.report?.(reportEntry({ label: "Resume/CV", kind: "file", required: true, outcome: "FILLED", source: "profile", value: c.profile.resume?.name }));
        yield { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", proof: fakeProof(), isResolved: async () => false };
      },
    };
    await run(a.id, deps(filler, {}, { loadResume: async () => ({ name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") }) }));
    const report = await getRunReport(db, user.id, a.id, keyring);
    expect(report?.readable && attachedResume(allEntries(report.view))?.file).toEqual({ key, tailored: false, company: "Acme" });
  });

  it("keeps the furthest attempt's answers when a later one stops at a code", async () => {
    const { app: a, user } = await seedApplication(db);
    await run(a.id, deps(form({ Team: "Growth" }).filler));
    await resumePrepared(db, user.id, a.id);
    const atCode: FormFiller = {
      matches: () => true,
      async *run(): AsyncGenerator<StepResult> {
        yield { kind: "NEEDS_HUMAN", reason: "LOGIN_REQUIRED", detail: MAIL_WORDS.noInbox, isResolved: async () => false };
      },
    };
    await run(a.id, deps(atCode), 1);

    expect(await listPrepared(db, user.id)).toMatchObject([{ id: a.id, reason: "LOGIN_REQUIRED", filled: 3, notes: [MAIL_WORDS.noInbox] }]);
    const report = await getRunReport(db, user.id, a.id, keyring);
    expect(report?.readable && report.view.filled.map((e) => e.label)).toEqual(expect.arrayContaining(["City", "Team"]));
    const kept = await loadPrepared(db, user.id, a.id, keyring);
    expect(kept?.answers).toEqual(expect.arrayContaining([expect.objectContaining({ labelKey: "team", values: ["Growth"] })]));
  });

  it("lists what is still needed", async () => {
    const { app: a, user } = await seedApplication(db);
    await run(a.id, deps(form().filler));
    expect(await listPrepared(db, user.id)).toMatchObject([{ id: a.id, needs: ["Team"], saved: true }]);
  });

  it("never parks an application with a Submit press on record", async () => {
    const { app: a, user } = await seedApplication(db);
    await db.insert(submissions).values({ userId: user.id, applicationId: a.id, attempt: 0, gateSnapshot: { reasons: [], labels: [] } });
    await run(a.id, deps(form().filler));
    expect(await app(a.id)).toMatchObject({ status: "FAILED", failureCode: "SUBMIT_UNKNOWN" });
    expect(await db.select().from(preparedApplications).where(eq(preparedApplications.applicationId, a.id))).toEqual([]);
  });

  it("parks at once when only the user can finish an automatic submission, and does not re-park on reopen", async () => {
    const { app: a, user } = await seedApplication(db);
    await saveAutoSubmitSettings(db, user.id, { enabled: true, dailyCap: 10, allowAiEssays: true, blockedCompanies: [] });
    const storage = new LocalDiskStorage(dir);
    await run(a.id, deps(form().filler, { HUMAN_WAIT_TIMEOUT_MS: "20000" }, { storage }));
    expect(await app(a.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED" });
    expect((await listPrepared(db, user.id))[0]?.notes.join(" ")).toContain("Team");

    await resumePrepared(db, user.id, a.id);
    const second = run(a.id, deps(form().filler, { HUMAN_WAIT_TIMEOUT_MS: "1500" }, { storage }), 1);
    await vi.waitFor(async () => expect((await app(a.id)).status).toBe("AWAITING_HUMAN"), { timeout: 5000 });
    await second;
  });

  it("a reopened run still waits for a free slot", async () => {
    const { app: a, user } = await seedApplication(db);
    await run(a.id, deps(form().filler));
    await resumePrepared(db, user.id, a.id);
    const busy = await seedApplication(db);
    await db.update(applications).set({ status: "RUNNING" }).where(eq(applications.id, busy.app.id));
    await expect(run(a.id, deps(form().filler, { MAX_ACTIVE_RUNS: "1" }), 1)).rejects.toBeInstanceOf(DelayedError);
    expect((await app(a.id)).status).toBe("QUEUED");
  });
});
