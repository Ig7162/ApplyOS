import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pino from "pino";
import { deleteOldRunSteps, getRunTimeline } from "@/db/run-timeline";
import type { FillReportEntry } from "@/domain/fill-report";
import { EEO_STEP_LABEL, MAX_SNAPSHOTS_PER_ATTEMPT, MAX_STEPS_PER_ATTEMPT, runStepEventSchema, sanitizeStepLabel } from "@/domain/run-timeline";
import { isValidStorageKey, storageKeyOwner } from "@/lib/storage";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { createRunRecorder } from "./run-recorder";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const log = pino({ level: "silent" });
const entry = (over: Partial<FillReportEntry> = {}): FillReportEntry =>
  ({ label: "First name", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "SECRETVALUE", ...over });
const recorderFor = (app: { id: string; userId: string }, over: Partial<Parameters<typeof createRunRecorder>[0]> = {}) =>
  createRunRecorder({ db, userId: app.userId, applicationId: app.id, attempt: 0, log, ...over });

describe("sanitizeStepLabel", () => {
  it("strips links, contact details, the user's own name and self-ID wording", () => {
    expect(sanitizeStepLabel("See https://x.com/a?token=1 or mail a@b.co, call (910) 555-1234", [])).toBe("See [link] or mail [email], call [number]");
    expect(sanitizeStepLabel("Welcome back, Jane Doe", ["Jane Doe"])).toBe("Welcome back, [you]");
    expect(sanitizeStepLabel("What is your gender?")).toBe(EEO_STEP_LABEL);
    expect(sanitizeStepLabel("x".repeat(200))).toHaveLength(90);
  });
});

describe("run recorder", () => {
  it("batches writes, publishes each step at once and never carries a value", async () => {
    const { app } = await seedApplication(db);
    const publish = vi.fn();
    const insert = vi.spyOn(db, "insert");
    const r = recorderFor(app, { publish });
    for (let i = 0; i < 10; i++) r.field(entry({ label: `Question ${i}` }));
    r.field(entry({ label: "Why us?", outcome: "AI_DRAFT", source: "ai" }));
    r.field(entry({ label: "Gender", source: "eeo" }));
    r.field(entry({ label: "jane_resume.pdf could not be swapped", kind: "file", outcome: "NEEDS_YOU" }));
    expect(publish).toHaveBeenCalledTimes(12);
    expect(insert).not.toHaveBeenCalled();
    await r.close();
    expect(insert).toHaveBeenCalledTimes(1);
    insert.mockRestore();

    const t = (await getRunTimeline(db, app.userId, app.id))!;
    expect(t.steps.map((s) => s.seq)).toEqual(t.steps.map((_, i) => i + 1));
    expect(t.steps.at(-2)?.kind).toBe("AI_ANSWERED");
    expect(t.steps.at(-1)?.label).toBe(EEO_STEP_LABEL);
    expect(t.counts).toMatchObject({ filled: 11, ai: 1, total: 12 });
    for (const [, message] of publish.mock.calls) runStepEventSchema.parse(JSON.parse(message as string));
    expect(JSON.stringify([t, publish.mock.calls])).not.toContain("SECRETVALUE");
  });

  it("caps the steps of an attempt and still records how it ended", async () => {
    const { app } = await seedApplication(db);
    const r = recorderFor(app);
    for (let i = 0; i < MAX_STEPS_PER_ATTEMPT + 50; i++) r.step("PAGE");
    r.step("FAILED", { label: "AUTOMATION_ERROR" });
    await r.close();
    const t = (await getRunTimeline(db, app.userId, app.id))!;
    expect(t.steps.length).toBeLessThanOrEqual(MAX_STEPS_PER_ATTEMPT);
    expect(t.steps.at(-1)?.kind).toBe("FAILED");
  });

  it("never throws when the database or Redis fails, and removes a picture it could not record", async () => {
    const remove = vi.fn(async () => {});
    const r = createRunRecorder({
      db, log, userId: "00000000-0000-0000-0000-000000000000", applicationId: "00000000-0000-0000-0000-000000000000", attempt: 0,
      publish: () => Promise.reject(new Error("redis down")),
      snapshots: { put: async () => {}, get: async () => null, delete: remove },
    });
    const key = await r.snapshot({ screenshot: async () => Buffer.from("x") } as never);
    r.step("WAITING_FOR_YOU", { snapshotKey: key });
    await expect(r.close()).resolves.toBeUndefined();
    expect(remove).toHaveBeenCalledWith(key);
  });

  it("takes at most the allowed number of screenshots under owner-bound keys", async () => {
    const { app } = await seedApplication(db);
    const put = vi.fn(async () => {});
    const r = recorderFor(app, { snapshots: { put, get: async () => null, delete: async () => {} } });
    const keys: Array<string | null> = [];
    for (let i = 0; i < 6; i++) keys.push(await r.snapshot({ screenshot: async () => Buffer.from("x") } as never));
    expect(put).toHaveBeenCalledTimes(MAX_SNAPSHOTS_PER_ATTEMPT);
    expect(isValidStorageKey(keys[0]!)).toBe(true);
    expect(storageKeyOwner(keys[0]!)).toBe(app.userId);
  });

  it("is readable only by its owner, ordered, per attempt", async () => {
    const { app } = await seedApplication(db);
    const other = await seedApplication(db);
    let at = 0;
    const first = recorderFor(app, { now: () => new Date(1000 * ++at) });
    first.step("OPENED");
    first.step("WAITING_FOR_YOU");
    first.step("RESUMED", { acted: true });
    await first.close();
    const second = recorderFor(app, { attempt: 1, now: () => new Date(10_000) });
    second.step("OPENED");
    await second.close();

    expect(await getRunTimeline(db, other.app.userId, app.id)).toBeNull();
    expect(await getRunTimeline(db, app.userId, app.id)).toMatchObject({ attempt: 1, attempts: [0, 1] });
    const t = await getRunTimeline(db, app.userId, app.id, 0);
    expect(t?.steps.map((s) => [s.kind, s.offsetMs])).toEqual([["OPENED", 0], ["WAITING_FOR_YOU", 1000], ["RESUMED", 2000]]);
    expect(t?.waitingMs).toBe(1000);
  });

  it("deletes screenshots after 30 days and steps after a year", async () => {
    const { app } = await seedApplication(db);
    const r = recorderFor(app, { now: () => new Date("2026-01-01T00:00:00Z") });
    r.step("WAITING_FOR_YOU", { snapshotKey: `runs/${app.userId}/${app.id}/0-1.jpg` });
    await r.close();
    const remove = vi.fn(async () => {});
    await deleteOldRunSteps(db, remove, new Date("2026-03-01T00:00:00Z"));
    expect(remove).toHaveBeenCalledWith(`runs/${app.userId}/${app.id}/0-1.jpg`);
    expect((await getRunTimeline(db, app.userId, app.id))?.steps[0]?.snapshotKey).toBeNull();
    await deleteOldRunSteps(db, remove, new Date("2027-03-01T00:00:00Z"));
    expect((await getRunTimeline(db, app.userId, app.id))?.steps).toEqual([]);
  });
});
