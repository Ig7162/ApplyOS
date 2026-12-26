import { eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applications } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { recoverStuckRuns, type RecoverDeps } from "./recover-startup";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

describe("recoverStuckRuns", () => {
  it("re-queues only idle RUNNING runs without a heartbeat", async () => {
    const old = new Date(Date.now() - 10 * 60_000);
    const running = { status: "RUNNING" as const, startedAt: old, updatedAt: old };
    const stuck = await seedApplication(t.db, running);
    const beating = await seedApplication(t.db, running);
    const fresh = await seedApplication(t.db, { ...running, updatedAt: new Date() });
    const enqueue = vi.fn(async () => {});
    const deps = {
      db: t.db,
      redis: { exists: async (key: string) => (key.includes(beating.app.id) ? 1 : 0), publish: async () => 0 },
      docker: { listManaged: async () => [] },
      workerHostId: "compose",
      enqueue,
      log: pino({ level: "silent" }),
    } as unknown as RecoverDeps;

    expect(await recoverStuckRuns(deps, 5 * 60_000)).toBe(1);
    expect(enqueue).toHaveBeenCalledWith(stuck.app.id, expect.any(Number), 15_000);
    const status = async (id: string) => (await t.db.select({ s: applications.status }).from(applications).where(eq(applications.id, id)))[0]?.s;
    expect(await status(stuck.app.id)).toBe("QUEUED");
    expect(await status(beating.app.id)).toBe("RUNNING");
    expect(await status(fresh.app.id)).toBe("RUNNING");
  });
});
