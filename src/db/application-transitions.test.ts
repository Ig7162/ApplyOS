import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { applicationEvents, applications } from "./schema";
import { TransitionConflictError, transitionApplication, updateLiveRunnerFields } from "./application-transitions";
import { issueLiveViewToken, redeemLiveViewToken } from "./live-view-tokens";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const events = (id: string) => db.select().from(applicationEvents).where(eq(applicationEvents.applicationId, id));

async function toRunning(attemptOverrides = {}) {
  const { app } = await seedApplication(db, attemptOverrides);
  await transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  await updateLiveRunnerFields(db, app.id, app.attemptCount, {
    containerId: "c1",
    runnerHost: `applyos-run-${app.id}`,
    vncWsPort: 6080,
  });
  return app;
}

describe("transitionApplication", () => {
  it("applies the CAS and writes an event", async () => {
    const { app } = await seedApplication(db);
    const out = await transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
    expect(out.status).toBe("RUNNING");
    expect(out.startedAt).toBeInstanceOf(Date);
    const ev = await events(app.id);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ fromStatus: "QUEUED", toStatus: "RUNNING", actor: "WORKER" });
  });

  it("throws TransitionConflictError when the expected status is wrong, and writes no event", async () => {
    const { app } = await seedApplication(db);
    await expect(
      transitionApplication(db, { id: app.id, from: "RUNNING", to: "SUBMITTED", actor: "WORKER" }),
    ).rejects.toBeInstanceOf(TransitionConflictError);
    expect(await events(app.id)).toHaveLength(0);
  });

  it("fences stale attempts", async () => {
    const { app } = await seedApplication(db);
    await expect(
      transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER", expectedAttempt: 99 }),
    ).rejects.toBeInstanceOf(TransitionConflictError);
  });

  it("two racing claims: exactly one wins", async () => {
    const { app } = await seedApplication(db);
    const results = await Promise.allSettled([
      transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" }),
      transitionApplication(db, { id: app.id, from: "QUEUED", to: "FAILED", actor: "USER", failureCode: "CANCELLED", failureReason: "x" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("leaving a live status clears runner and token state", async () => {
    const app = await toRunning();
    await issueLiveViewToken(db, app.id, "VIEW");
    const out = await transitionApplication(db, {
      id: app.id, from: "RUNNING", to: "FAILED", actor: "WORKER", failureCode: "AUTOMATION_ERROR", failureReason: "boom",
    });
    expect(out).toMatchObject({ containerId: null, runnerHost: null, vncWsPort: null, vncTokenHash: null, vncTokenScope: null });
  });

  it("retry FAILED -> QUEUED increments attempt_count", async () => {
    const { app } = await seedApplication(db);
    await transitionApplication(db, { id: app.id, from: "QUEUED", to: "FAILED", actor: "USER", failureCode: "CANCELLED", failureReason: "x" });
    const out = await transitionApplication(db, { id: app.id, from: "FAILED", to: "QUEUED", actor: "USER" });
    expect(out.attemptCount).toBe(1);
    expect(out.failureReason).toBeNull();
  });

  it("calls onCommitted after commit and ignores its errors", async () => {
    const { app } = await seedApplication(db);
    let seen = "";
    await transitionApplication(db, {
      id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER",
      onCommitted: (a) => { seen = a.status; throw new Error("redis down"); },
    });
    expect(seen).toBe("RUNNING");
  });
});

describe("live view tokens", () => {
  it("VIEW token redeems exactly once", async () => {
    const app = await toRunning();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    const first = await redeemLiveViewToken(db, app.id, token);
    expect(first).toMatchObject({ scope: "VIEW", status: "RUNNING", vncWsPort: 6080, userId: app.userId });
    expect(await redeemLiveViewToken(db, app.id, token)).toBeNull();
  });

  it("rejects a wrong token and leaves the real one intact", async () => {
    const app = await toRunning();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    expect(await redeemLiveViewToken(db, app.id, "nope")).toBeNull();
    expect(await redeemLiveViewToken(db, app.id, token)).not.toBeNull();
  });

  it("a different user cannot redeem or burn the token; the owner still can, once", async () => {
    const app = await toRunning();
    const { user: other } = await seedApplication(db);
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    expect(await redeemLiveViewToken(db, app.id, token, other.id)).toBeNull();
    expect(await redeemLiveViewToken(db, app.id, token, app.userId)).toMatchObject({ userId: app.userId, scope: "VIEW" });
    expect(await redeemLiveViewToken(db, app.id, token, app.userId)).toBeNull();
  });

  it("rejects an expired token", async () => {
    const app = await toRunning();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW", new Date(Date.now() - 10 * 60_000));
    expect(await redeemLiveViewToken(db, app.id, token)).toBeNull();
  });

  it("CONTROL tokens only while AWAITING_HUMAN", async () => {
    const app = await toRunning();
    await expect(issueLiveViewToken(db, app.id, "CONTROL")).rejects.toThrow();
    await transitionApplication(db, { id: app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "CAPTCHA" });
    const { token } = await issueLiveViewToken(db, app.id, "CONTROL");
    expect(await redeemLiveViewToken(db, app.id, token)).toMatchObject({ scope: "CONTROL", status: "AWAITING_HUMAN" });
  });

  it("cannot issue tokens for non-live applications", async () => {
    const { app } = await seedApplication(db);
    await expect(issueLiveViewToken(db, app.id, "VIEW")).rejects.toThrow();
  });
});

describe("schema checks", () => {
  it("token columns must be set together", async () => {
    const app = await toRunning();
    await expect(
      db.update(applications).set({ vncTokenHash: "abc" }).where(eq(applications.id, app.id)),
    ).rejects.toThrow();
  });
  it("updateLiveRunnerFields refuses stale attempts and non-live apps", async () => {
    const app = await toRunning();
    await expect(updateLiveRunnerFields(db, app.id, 7, { containerId: "x" })).rejects.toThrow();
    const { app: queued } = await seedApplication(db);
    await expect(updateLiveRunnerFields(db, queued.id, 0, { containerId: "x" })).rejects.toThrow();
  });
});
