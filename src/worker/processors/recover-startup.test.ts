import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import pino from "pino";
import type { Redis } from "ioredis";
import { applicationEvents, applications } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { transitionApplication } from "@/db/application-transitions";
import type { DockerClient, ManagedContainer } from "../docker/client";
import { decideStartupRecovery, recoverLostRuns, RUNNER_LOST_MESSAGE } from "./recover-startup";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => { ctx = await createTestDb(); db = ctx.db; });
afterAll(async () => { await ctx.close(); });

const redis = { publish: vi.fn(async () => 1) } as unknown as Redis;
const log = pino({ level: "silent" });
const container = (appId: string, o: Partial<ManagedContainer> = {}): ManagedContainer => ({
  id: `c-${appId}`, name: `applyos-run-${appId}`, appId, attempt: 0, workerHost: "h", deadline: null, state: "running", ...o,
});
const dockerWith = (list: ManagedContainer[] | Error) =>
  ({ listManaged: vi.fn(async () => { if (list instanceof Error) throw list; return list; }) }) as unknown as DockerClient;

async function seedLive(status: "RUNNING" | "AWAITING_HUMAN") {
  const { app } = await seedApplication(db);
  await transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  if (status === "AWAITING_HUMAN") await transitionApplication(db, { id: app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "CAPTCHA" });
  return app.id;
}
const state = async (id: string) => (await db.select().from(applications).where(eq(applications.id, id)))[0];

describe("decideStartupRecovery", () => {
  const apps = [
    { id: "r1", status: "RUNNING" as const, attemptCount: 0 },
    { id: "h1", status: "AWAITING_HUMAN" as const, attemptCount: 0 },
    { id: "q1", status: "QUEUED" as const, attemptCount: 0 },
  ];
  it("leaves runs whose container is alive alone", () => {
    expect(decideStartupRecovery([container("r1"), container("h1")], apps, new Set())).toEqual([]);
  });
  it("re-queues RUNNING once, fails AWAITING_HUMAN, ignores QUEUED", () => {
    expect(decideStartupRecovery([], apps, new Set())).toEqual([
      { kind: "REQUEUE", id: "r1", attempt: 0 },
      { kind: "FAIL", id: "h1", from: "AWAITING_HUMAN", attempt: 0, reason: RUNNER_LOST_MESSAGE },
    ]);
  });
  it("fails RUNNING instead when it was already re-queued once", () => {
    expect(decideStartupRecovery([], [apps[0]], new Set(["r1"]))[0]).toMatchObject({ kind: "FAIL", from: "RUNNING" });
  });
  it("treats an exited or other-attempt container as gone", () => {
    expect(decideStartupRecovery([container("r1", { state: "exited" })], [apps[0]], new Set())).toHaveLength(1);
    expect(decideStartupRecovery([container("r1", { attempt: 3 })], [apps[0]], new Set())).toHaveLength(1);
  });
});

describe("recoverLostRuns", () => {
  it("re-queues a RUNNING run once, then fails it the second time; AWAITING_HUMAN fails as RUNNER_LOST", async () => {
    const running = await seedLive("RUNNING");
    const waiting = await seedLive("AWAITING_HUMAN");
    const enqueue = vi.fn(async () => {});
    const deps = { db, redis, docker: dockerWith([]), workerHostId: "h", enqueue, log };

    await recoverLostRuns(deps);
    expect(await state(running)).toMatchObject({ status: "QUEUED", attemptCount: 1 });
    expect(enqueue).toHaveBeenCalledWith(running, 1);
    expect(await state(waiting)).toMatchObject({ status: "FAILED", failureCode: "RUNNER_LOST", failureReason: RUNNER_LOST_MESSAGE });

    // Idempotent: nothing is live any more.
    expect(await recoverLostRuns(deps)).toEqual([]);

    // It runs again and is lost again: this time it fails instead of looping.
    await transitionApplication(db, { id: running, from: "QUEUED", to: "RUNNING", actor: "WORKER", expectedAttempt: 1 });
    await recoverLostRuns(deps);
    expect(await state(running)).toMatchObject({ status: "FAILED", failureCode: "RUNNER_LOST" });
    expect(enqueue).toHaveBeenCalledTimes(1);
    const evs = await db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, running));
    expect(evs.some((e) => (e.metadata as Record<string, unknown>).recovery === "RUNNER_LOST")).toBe(true);
  });

  it("does nothing when the container exists, or when Docker cannot be listed", async () => {
    const waiting = await seedLive("AWAITING_HUMAN");
    const enqueue = vi.fn(async () => {});
    await recoverLostRuns({ db, redis, docker: dockerWith([container(waiting)]), workerHostId: "h", enqueue, log });
    expect((await state(waiting)).status).toBe("AWAITING_HUMAN");
    await recoverLostRuns({ db, redis, docker: dockerWith(new Error("docker down")), workerHostId: "h", enqueue, log });
    expect((await state(waiting)).status).toBe("AWAITING_HUMAN");
  });
});
