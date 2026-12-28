import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveProof } from "@/db/form-proofs";
import { saveRunReport } from "@/db/run-reports";
import { saveSubmitLock } from "@/db/submit-lock";
import { listPresses } from "@/db/submit-presses";
import { applicationEvents, applications, submissions } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { SUBMIT_LOCKED } from "@/domain/submit-lock";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";
import { fakeProofResult } from "@/test/proof";
import { submitNowAction, submitProgressAction } from "./actions";

const keyring = { current: parseEeoKey("c".repeat(64)), previous: [] };
const DEVICE = { sessionId: "00000000-0000-4000-8000-000000000001", signedInAt: new Date("2026-12-27T15:00:00Z"), device: "Chrome on a Mac" };
const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, sent: [] as unknown[] }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId, device: DEVICE }) }));
vi.mock("@/lib/report-keyring", () => ({ reportKeyring: () => keyring }));
vi.mock("@/lib/queue-server", () => ({ getRedis: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({ sendRunSignal: async (_r: unknown, _id: string, s: unknown) => void state.sent.push(s) }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => {
  state.sent = [];
});

async function seed(opts: { reason?: "FINAL_REVIEW" | "CAPTCHA"; canSubmit?: boolean; left?: boolean; status?: "RUNNING"; unchecked?: boolean } = {}) {
  const s = await seedApplication(t.db);
  await t.db
    .update(applications)
    .set(opts.status ? { status: opts.status, startedAt: new Date() } : { status: "AWAITING_HUMAN", humanActionReason: opts.reason ?? "FINAL_REVIEW", startedAt: new Date() })
    .where(eq(applications.id, s.app.id));
  await t.db.insert(applicationEvents).values({
    applicationId: s.app.id, fromStatus: "RUNNING", toStatus: "AWAITING_HUMAN", actor: "WORKER",
    metadata: opts.canSubmit === false ? {} : { submitNow: true },
  });
  await saveRunReport(t.db, {
    userId: s.user.id, applicationId: s.app.id, attempt: 0,
    entries: [reportEntry({ label: "Why us?", kind: "text", required: true, outcome: opts.left ? "NEEDS_YOU" : "FILLED", source: opts.left ? "none" : "you" })],
  }, keyring);
  if (!opts.unchecked) await saveProof(t.db, { userId: s.user.id, applicationId: s.app.id, attempt: 0, result: fakeProofResult() });
  state.userId = s.user.id;
  return s;
}

describe("submitNowAction", () => {
  it("signals the run as the signed-in user", async () => {
    const s = await seed();
    const r = await submitNowAction(s.app.id, true);
    expect(r).toMatchObject({ ok: true });
    expect(state.sent).toMatchObject([{ kind: "SUBMIT_NOW", actor: "USER", userId: s.user.id, attempt: 0 }]);
    expect(await submitProgressAction(s.app.id, r.ok ? r.at : "")).toMatchObject({ status: "AWAITING_HUMAN", result: null });
  });

  it("refuses a form that was never checked", async () => {
    const s = await seed({ unchecked: true });
    expect(await submitNowAction(s.app.id, true)).toMatchObject({ ok: false, error: expect.stringMatching(/hasn't been checked/) });
    expect(state.sent).toEqual([]);
  });

  it("refuses another user's application", async () => {
    const s = await seed();
    state.userId = (await seedApplication(t.db)).user.id;
    expect(await submitNowAction(s.app.id, true)).toEqual({ ok: false, error: "Not found." });
    expect(await submitProgressAction(s.app.id, "x")).toBeNull();
    expect(state.sent).toEqual([]);
  });

  it.each([
    ["still running", { status: "RUNNING" as const }, /isn't waiting/],
    ["another kind of wait", { reason: "CAPTCHA" as const }, /isn't waiting/],
    ["no submit target", { canSubmit: false }, /live view/],
    ["a required field empty", { left: true }, /still empty/],
  ])("refuses when %s", async (_name, opts, why) => {
    const s = await seed(opts);
    expect(await submitNowAction(s.app.id, true)).toEqual({ ok: false, error: expect.stringMatching(why) });
    expect(state.sent).toEqual([]);
  });

  it("refuses once Submit has been pressed", async () => {
    const s = await seed();
    await t.db.insert(submissions).values({ userId: s.user.id, applicationId: s.app.id, attempt: 0, auto: false, gateSnapshot: { reasons: [], labels: [] } });
    expect(await submitNowAction(s.app.id, true)).toEqual({ ok: false, error: expect.stringMatching(/already pressed/) });
  });

  it("refuses every form while the submit lock is on, and sends again once it is off", async () => {
    const s = await seed();
    await saveSubmitLock(t.db, s.user.id, true);
    expect(await submitNowAction(s.app.id, true)).toEqual({ ok: false, error: SUBMIT_LOCKED });
    expect(state.sent).toEqual([]);
    expect(await listPresses(t.db, s.user.id, s.app.id)).toEqual([]);
    await saveSubmitLock(t.db, s.user.id, false);
    expect(await submitNowAction(s.app.id, true)).toMatchObject({ ok: true });
  });

  it("refuses a call that was not confirmed", async () => {
    const s = await seed();
    expect(await submitNowAction(s.app.id, undefined as unknown as true)).toEqual({ ok: false, error: expect.stringMatching(/confirm/) });
    expect(state.sent).toEqual([]);
  });

  it("records the device before the run is asked", async () => {
    const s = await seed();
    await submitNowAction(s.app.id, true);
    expect(await listPresses(t.db, s.user.id, s.app.id)).toMatchObject([{ kind: "SUBMIT", device: "Chrome on a Mac", signedInAt: DEVICE.signedInAt }]);
    const other = await seedApplication(t.db);
    expect(await listPresses(t.db, other.user.id, s.app.id)).toEqual([]);
  });
});
