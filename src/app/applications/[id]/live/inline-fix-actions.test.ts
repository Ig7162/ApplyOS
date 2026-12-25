import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listLearnedAnswers } from "@/db/learned-answers";
import { loadPrepared, savePrepared } from "@/db/prepared";
import { getRunReport, saveRunReport } from "@/db/run-reports";
import { getRunTimeline } from "@/db/run-timeline";
import { applicationEvents, applications } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { findPrepared } from "@/domain/prepared";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";
import { submitInlineFixAction, tickConsentAction } from "./inline-fix-actions";

const keyring = { current: parseEeoKey("c".repeat(64)), previous: [] };
const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, inputAt: null as string | null, sent: [] as unknown[] }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/report-keyring", () => ({ reportKeyring: () => keyring }));
vi.mock("@/lib/queue-server", () => ({ getRedis: () => ({ get: async () => state.inputAt }) }));
vi.mock("@/queue/enqueue", () => ({ sendRunSignal: async (_r: unknown, _id: string, s: unknown) => void state.sent.push(s) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => {
  state.sent = [];
  state.inputAt = null;
});

async function seed(status: "AWAITING_HUMAN" | "PREPARED") {
  const s = await seedApplication(t.db);
  const set = status === "PREPARED"
    ? { status: "FAILED" as const, failureCode: "PREPARED", failureReason: "Prepared", failedAt: new Date() }
    : { status: "AWAITING_HUMAN" as const, humanActionReason: "UNKNOWN_FIELD" as const, startedAt: new Date() };
  await t.db.update(applications).set(set).where(eq(applications.id, s.app.id));
  if (status === "AWAITING_HUMAN") {
    await t.db.insert(applicationEvents).values({ applicationId: s.app.id, fromStatus: "RUNNING", toStatus: "AWAITING_HUMAN", actor: "WORKER" });
  }
  const open = (label: string, kind: string, options?: string[]) => reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", options });
  const ids = { userId: s.user.id, applicationId: s.app.id };
  await saveRunReport(t.db, { ...ids, attempt: s.app.attemptCount, entries: [open("Preferred team", "select", ["Infra", "Web"]), open("Desired salary", "text"), open("Signature", "text")] }, keyring);
  state.userId = s.user.id;
  return { ...ids, attempt: s.app.attemptCount };
}

describe("submitInlineFixAction", () => {
  it("signals the worker with the report's kind and the page's option text", async () => {
    const s = await seed("AWAITING_HUMAN");
    expect(await submitInlineFixAction(s.applicationId, "Preferred team", ["web"])).toMatchObject({ ok: true, saved: false });
    expect(state.sent).toMatchObject([{ kind: "FILL_FIELD", label: "Preferred team", fieldKind: "select", values: ["Web"], userId: s.userId, attempt: s.attempt }]);
  });

  it("refuses another user, unknown and blocked fields, and bad values", async () => {
    const s = await seed("AWAITING_HUMAN");
    for (const [label, value] of [["Signature", "x"], ["Never asked", "x"], ["Preferred team", "Data"]] as const) {
      expect((await submitInlineFixAction(s.applicationId, label, [value])).ok).toBe(false);
    }
    state.userId = (await seed("AWAITING_HUMAN")).userId;
    expect((await submitInlineFixAction(s.applicationId, "Preferred team", ["Web"])).ok).toBe(false);
    expect(state.sent).toEqual([]);
  });

  it("refuses while the user is typing in the browser", async () => {
    const s = await seed("AWAITING_HUMAN");
    state.inputAt = String(Date.now() - 3000);
    expect(await submitInlineFixAction(s.applicationId, "Preferred team", ["Web"])).toEqual({ ok: false, error: "You're typing in the browser — try again in a moment" });
    expect(state.sent).toEqual([]);
  });

  it("refuses an application that is not waiting or prepared", async () => {
    const s = await seed("AWAITING_HUMAN");
    await t.db.update(applications).set({ status: "RUNNING", humanActionReason: null }).where(eq(applications.id, s.applicationId));
    expect((await submitInlineFixAction(s.applicationId, "Preferred team", ["Web"])).ok).toBe(false);
  });

  it("saves into a prepared application, for the replay and as a learned answer", async () => {
    const s = await seed("PREPARED");
    await savePrepared(t.db, { ...s, answers: [], needs: ["Preferred team"], notes: [], reason: "UNKNOWN_FIELD", humanTouched: false, tailoredResumeId: null }, keyring);
    expect(await submitInlineFixAction(s.applicationId, "Preferred team", ["Web"])).toMatchObject({ ok: true, saved: true });
    const prior = await loadPrepared(t.db, s.userId, s.applicationId, keyring);
    expect(prior).toMatchObject({ humanTouched: true, autoEligible: false });
    expect(findPrepared({ label: "Preferred team", kind: "select", options: ["Infra", "Web"] }, prior!.answers)?.value).toBe("Web");
    expect((await listLearnedAnswers(t.db, s.userId)).map((a) => a.values)).toEqual([["Web"]]);
    const report = await getRunReport(t.db, s.userId, s.applicationId, keyring);
    expect(report?.readable && report.view.filled[0]?.fix?.state).toBe("SAVED");
    expect(state.sent).toEqual([]);
  });

  it("changes an answered field while waiting, and on a prepared application with a run step", async () => {
    for (const mode of ["AWAITING_HUMAN", "PREPARED"] as const) {
      const s = await seed(mode);
      const answered = reportEntry({ label: "Favorite editor", kind: "text", required: false, outcome: "FILLED", source: "profile", value: "Old" });
      await saveRunReport(t.db, { ...s, entries: [answered] }, keyring);
      if (mode === "PREPARED") await savePrepared(t.db, { ...s, answers: [], needs: [], notes: [], reason: "FINAL_REVIEW", humanTouched: false, tailoredResumeId: null }, keyring);
      expect(await submitInlineFixAction(s.applicationId, "Favorite editor", ["New"])).toMatchObject({ ok: true, saved: mode === "PREPARED" });
      if (mode === "PREPARED") {
        expect(await loadPrepared(t.db, s.userId, s.applicationId, keyring)).toMatchObject({ humanTouched: true, autoEligible: false });
        const timeline = await getRunTimeline(t.db, s.userId, s.applicationId);
        expect(timeline?.steps.at(-1)).toMatchObject({ kind: "FIELD_FILLED", label: "Favorite editor" });
      }
    }
    expect(state.sent).toHaveLength(1);
  });
});

describe("tickConsentAction", () => {
  const WORDING = "I have read the Privacy Notice and agree to it.";
  const ARBITRATION = "I agree to the arbitration agreement";

  async function seedBox(status: "AWAITING_HUMAN" | "PREPARED") {
    const s = await seed(status);
    const box = (label: string) => reportEntry({ label, kind: "checkbox", required: true, outcome: "NEEDS_YOU", source: "none" });
    await saveRunReport(t.db, { ...s, entries: [box(WORDING), box(ARBITRATION)] }, keyring);
    return s;
  }

  it("signals one tick for the exact wording shown, and nothing is learned", async () => {
    const s = await seedBox("AWAITING_HUMAN");
    expect(await tickConsentAction(s.applicationId, WORDING, WORDING)).toMatchObject({ ok: true, saved: false });
    expect(state.sent).toMatchObject([{ kind: "FILL_FIELD", label: WORDING, fieldKind: "checkbox", values: ["I agree"], userId: s.userId }]);
    expect(await listLearnedAnswers(t.db, s.userId)).toEqual([]);
  });

  it("refuses other wording, arbitration, the inline-fix door, another user and a prepared application", async () => {
    const s = await seedBox("AWAITING_HUMAN");
    expect((await tickConsentAction(s.applicationId, WORDING, `${WORDING} And marketing.`)).ok).toBe(false);
    expect((await tickConsentAction(s.applicationId, ARBITRATION, ARBITRATION)).ok).toBe(false);
    expect((await submitInlineFixAction(s.applicationId, WORDING, ["I agree"])).ok).toBe(false);
    const prepared = await seedBox("PREPARED");
    expect((await tickConsentAction(prepared.applicationId, WORDING, WORDING)).ok).toBe(false);
    state.userId = (await seed("AWAITING_HUMAN")).userId;
    expect((await tickConsentAction(s.applicationId, WORDING, WORDING)).ok).toBe(false);
    expect(state.sent).toEqual([]);
  });
});
