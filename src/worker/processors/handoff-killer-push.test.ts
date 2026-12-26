import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveRunReport } from "@/db/run-reports";
import { reportEntry } from "@/domain/fill-report";
import { createTestDb, seedApplication } from "@/test/pglite";
import { runHandoffKillerPush, type OnceStore } from "./handoff-killer-push";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

function store() {
  const keys = new Map<string, string>();
  const redis: OnceStore = {
    set: async (k, v) => (keys.has(k) ? null : (keys.set(k, v), "OK")),
    get: async (k) => keys.get(k) ?? null,
    del: async (k) => keys.delete(k),
  };
  return { redis, keys, nextHour: () => keys.delete("applyos:handoff-killer:checked") };
}

async function asked(labels: string[]) {
  const s = await seedApplication(t.db);
  const entries = labels.map((label) => reportEntry({ label, kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" }));
  await saveRunReport(t.db, { userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount, entries }, null);
  return s.user.id;
}

/** 15:00 in America/New_York, today (reports are stamped with the real clock). */
const noonish = () => new Date(new Date().setUTCHours(19, 0, 0, 0));

describe("runHandoffKillerPush", () => {
  it("sends once a week, only with three or more questions, and retries when nothing went out", async () => {
    const many = await asked(["Editor of choice", "Favorite team", "Favorite snack"]);
    await asked(["Editor of choice", "Favorite team"]);
    const { redis, nextHour } = store();
    let delivered = 0;
    const push = vi.fn(async () => ({ sent: delivered, removed: 0, failed: 0 }));
    const run = () => runHandoffKillerPush({ db: t.db, redis, push, keyring: null, now: noonish() });

    await run();
    expect(push.mock.calls).toEqual([[many, { title: "ApplyOS", body: "3 questions stopped 1 application this week — answer them once", url: "/review/questions" }]]);
    nextHour();
    delivered = 1;
    await run();
    expect(push).toHaveBeenCalledTimes(2);
    nextHour();
    await run();
    expect(push).toHaveBeenCalledTimes(2);
  });

  it("waits for daytime", async () => {
    const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
    await runHandoffKillerPush({ db: t.db, redis: store().redis, push, keyring: null, now: new Date(new Date().setUTCHours(8, 0, 0, 0)) });
    expect(push).not.toHaveBeenCalled();
  });
});
