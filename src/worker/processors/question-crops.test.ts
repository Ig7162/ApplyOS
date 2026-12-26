import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sweepQuestionCrops } from "@/db/question-crops";
import { applications } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { MAX_CROPS_PER_ATTEMPT } from "@/domain/question-crops";
import { isValidStorageKey, LocalDiskStorage, newCropKey, storageKeyOwner } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import type { PageLike } from "../automation/types";
import { captureQuestionCrops } from "./question-crops";

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "crops-"));
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

const entry = (label: string) => reportEntry({ label, kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" });
const found = { status: "FOUND" as const, rect: { x: 10, y: 10, width: 100, height: 30 }, password: false };
const ids = { userId: "11111111-1111-4111-8111-111111111111", applicationId: "22222222-2222-4222-8222-222222222222", attempt: 1 };
const page = (over: Partial<PageLike> = {}) =>
  ({ evaluate: async () => ({ x: 0, y: 0, width: 300, height: 100 }), screenshot: async () => Buffer.from("jpg"), ...over }) as unknown as PageLike;
const run = (o: Partial<Parameters<typeof captureQuestionCrops>[0]>) => {
  const put = vi.fn<(key: string, data: Uint8Array) => Promise<void>>(async () => undefined);
  const storage = { put, get: async () => null, delete: async () => undefined };
  return {
    put,
    saved: captureQuestionCrops({
      page: page(), focus: async () => found, entries: [entry("Team")], storage, ...ids, taken: new Set(),
      signal: new AbortController().signal, log: pino({ level: "silent" }), ...o,
    }),
  };
};

describe("captureQuestionCrops", () => {
  it("stores at most the cap per attempt, under the owner's key", async () => {
    const taken = new Set<string>();
    const many = Array.from({ length: 20 }, (_, i) => entry(`Question ${i}`));
    const r = run({ entries: many, taken });
    expect(await r.saved).toBe(MAX_CROPS_PER_ATTEMPT);
    const key = r.put.mock.calls[0]![0];
    expect(key).toBe(newCropKey(ids.userId, ids.applicationId, 1, "Question 0"));
    expect(isValidStorageKey(key)).toBe(true);
    expect(storageKeyOwner(key)).toBe(ids.userId);
    // A later page of the same attempt gets no more.
    expect(await run({ entries: [entry("One more")], taken }).saved).toBe(0);
  });

  it("takes nothing of a blocked field, a password box, a refused area or a huge picture", async () => {
    const focus = vi.fn(async () => found);
    expect(await run({ entries: [entry("Gender"), entry("Password")], focus }).saved).toBe(0);
    expect(focus).not.toHaveBeenCalled();
    expect(await run({ focus: async () => ({ ...found, password: true }) }).saved).toBe(0);
    expect(await run({ page: page({ evaluate: (async () => null) as unknown as PageLike["evaluate"] }) }).saved).toBe(0);
    expect(await run({ page: page({ screenshot: async () => Buffer.alloc(700 * 1024) }) }).saved).toBe(0);
  });

  it("never throws, and stops on its time budget", async () => {
    expect(await run({ focus: async () => Promise.reject(new Error("gone")) }).saved).toBe(0);
    const started = Date.now();
    expect(await run({ entries: [entry("A"), entry("B"), entry("C")], focus: () => new Promise(() => {}), totalMs: 100 }).saved).toBe(0);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("sweepQuestionCrops", () => {
  it("keeps a waiting application's pictures for 14 days and drops them on submit, discard or deletion", async () => {
    const storage = new LocalDiskStorage(dir);
    const make = async (set: Record<string, unknown> | null) => {
      const s = await seedApplication(t.db);
      if (set) await t.db.update(applications).set(set).where(eq(applications.id, s.app.id));
      const key = newCropKey(s.user.id, s.app.id, 1, "Team");
      await storage.put(key, new Uint8Array([1]));
      return key;
    };
    const waiting = await make({ status: "AWAITING_HUMAN", humanActionReason: "UNKNOWN_FIELD", startedAt: new Date() });
    const prepared = await make({ status: "FAILED", failureCode: "PREPARED", failureReason: "Prepared", failedAt: new Date() });
    const discarded = await make({ status: "FAILED", failureCode: "CANCELLED", failureReason: "x", failedAt: new Date() });
    const submitted = await make({ status: "SUBMITTED", startedAt: new Date(), submittedAt: new Date() });
    const orphan = newCropKey(ids.userId, ids.applicationId, 1, "Team");
    await storage.put(orphan, new Uint8Array([1]));

    expect(await sweepQuestionCrops(t.db, storage)).toBe(3);
    const left = async () => (await storage.listCrops()).map((c) => c.key).sort();
    expect(await left()).toEqual([waiting, prepared].sort());
    expect(discarded && submitted).toBeTruthy();

    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
    await utimes(path.join(dir, waiting), old, old);
    await sweepQuestionCrops(t.db, storage);
    expect(await left()).toEqual([prepared]);
  });
});
