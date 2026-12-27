import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reportEntry, type FillReportEntry } from "@/domain/fill-report";
import { correctionKey } from "@/domain/corrections";
import { loadEeoKeyring } from "@/lib/eeo-crypto";
import { fixOtherAnswers, reportWrongAnswer, type WrongDeps } from "@/lib/wrong-answer";
import { createTestDb, seedApplication } from "@/test/pglite";
import { deleteCorrection, listCorrections, saveCorrection, type SaveCorrection } from "./corrections";
import { savePreparedFix } from "./inline-fix";
import { listLearnedAnswers } from "./learned-answers";
import { getRunReport, saveRunReport } from "./run-reports";
import { answerCorrections, applications, preparedApplications, userSettings } from "./schema";
import { loadXrayViews, finishXray, requestXray } from "./xray";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const keyring = loadEeoKeyring({ EEO_ENCRYPTION_KEY: "ab".repeat(32) } as unknown as NodeJS.ProcessEnv);
const colour = (value: string) => reportEntry({ label: "Favourite colour", kind: "text", required: true, outcome: "FILLED", source: "past_answer", value });

type Seed = Awaited<ReturnType<typeof seedApplication>>;
type State = "waiting" | "prepared" | "submitted";

/** Another application of the same user (or the first), in `state`, with a report. */
async function make(state: State, entries: FillReportEntry[], owner?: Seed) {
  let s = await seedApplication(t.db);
  if (owner) {
    await t.db.update(applications).set({ userId: owner.user.id, candidateProfileId: owner.app.candidateProfileId }).where(eq(applications.id, s.app.id));
    s = { ...s, user: owner.user };
  }
  const set =
    state === "waiting" ? { status: "AWAITING_HUMAN" as const, humanActionReason: "FINAL_REVIEW" as const, startedAt: new Date() }
    : state === "prepared" ? { status: "FAILED" as const, failureCode: "PREPARED", failureReason: "parked", startedAt: new Date(), finishedAt: new Date() }
    : { status: "SUBMITTED" as const, startedAt: new Date(), submittedAt: new Date(), finishedAt: new Date() };
  await t.db.update(applications).set(set).where(eq(applications.id, s.app.id));
  await saveRunReport(t.db, { userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount, entries }, keyring);
  if (state === "prepared") {
    await t.db.insert(preparedApplications).values({ applicationId: s.app.id, userId: s.user.id, attempt: s.app.attemptCount, reason: "FINAL_REVIEW", needs: [], notes: [], humanTouched: false, autoEligible: false } as typeof preparedApplications.$inferInsert);
  }
  return s;
}

/** The Change path as the Server Action runs it: prepared saves, waiting is sent to the worker. */
function deps(userId: string) {
  const sent: Array<{ applicationId: string; values: string[] }> = [];
  const logged: unknown[] = [];
  const d: WrongDeps = {
    db: t.db,
    keyring,
    log: (codes) => void logged.push(codes),
    fix: async (applicationId, label, values) => {
      const [app] = await t.db.select().from(applications).where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
      if (app?.status === "FAILED") {
        const saved = await savePreparedFix(t.db, userId, applicationId, { label, values, at: new Date().toISOString() }, keyring);
        return saved.ok ? { ok: true, saved: true, at: "" } : { ok: false, error: saved.reason };
      }
      sent.push({ applicationId, values });
      return { ok: true, saved: false, at: "" };
    },
  };
  return { d, sent, logged };
}

const base = (applicationId: string, over: Partial<SaveCorrection> = {}): SaveCorrection => ({
  applicationId, label: "Favourite colour", kind: "text", effect: "ANSWER", values: ["SENTINEL-teal"], reason: "MISREAD", route: "learned", ...over,
});

describe("stored corrections", () => {
  it("are encrypted, owner-scoped, and the latest wins", async () => {
    const a = await seedApplication(t.db);
    const b = await seedApplication(t.db);
    expect(await saveCorrection(t.db, b.user.id, base(a.app.id), keyring)).toBeNull();
    expect(await saveCorrection(t.db, a.user.id, base(a.app.id), keyring)).toBe("ANSWER");
    const rows = await t.db.select().from(answerCorrections).where(eq(answerCorrections.userId, a.user.id));
    expect(JSON.stringify(rows)).not.toContain("SENTINEL");
    const [mine] = await listCorrections(t.db, a.user.id, keyring);
    expect(mine).toMatchObject({ values: ["SENTINEL-teal"], effect: "ANSWER" });
    expect(await listCorrections(t.db, b.user.id, keyring)).toEqual([]);
    expect(await deleteCorrection(t.db, b.user.id, mine!.id)).toBe(false);
    // Unreadable = the old route stays shut.
    expect((await listCorrections(t.db, a.user.id, null))[0]).toMatchObject({ effect: "ASK", values: [] });
    await saveCorrection(t.db, a.user.id, base(a.app.id, { effect: "BLANK", values: [] }), keyring);
    expect((await listCorrections(t.db, a.user.id, keyring)).map((c) => c.effect)).toEqual(["BLANK"]);
    expect(await deleteCorrection(t.db, a.user.id, mine!.id)).toBe(true);
  });

  it.each([
    ["Gender", "eeo"],
    ["Do you hold an active security clearance?", "saved_answer"],
    ["Street address", "profile"],
  ])("never hold the answer to %s", async (label, source) => {
    const a = await seedApplication(t.db);
    expect(await saveCorrection(t.db, a.user.id, base(a.app.id, { label, source }), keyring)).toBe("ASK");
    const [row] = await t.db.select().from(answerCorrections).where(eq(answerCorrections.userId, a.user.id));
    expect(row).toMatchObject({ effect: "ASK", answer: null });
  });
});

describe("This is wrong", () => {
  it("fixes a prepared form, finds the others, fixes only what was tapped, and never a submitted one", async () => {
    const first = await make("prepared", [colour("Red")]);
    const waiting = await make("waiting", [colour("Red")], first);
    const prepared = await make("prepared", [colour("Red")], first);
    const sent = await make("submitted", [colour("Red")], first);
    await make("waiting", [colour("Green")], first);
    const stranger = await make("waiting", [colour("Red")]);
    const { d, sent: signals, logged } = deps(first.user.id);
    const input = { applicationId: first.app.id, label: "Favourite colour", answer: { do: "answer" as const, values: ["Blue"] }, reason: "MISREAD" as const, updateSaved: false };

    const out = await reportWrongAnswer(d, first.user.id, input);
    expect(out).toMatchObject({ ok: true, form: "saved", next: "ANSWER", was: "Red" });
    if (!out.ok) return;
    expect(out.others.map((o) => [o.applicationId, o.state]).sort()).toEqual(
      [[waiting.app.id, "waiting"], [prepared.app.id, "prepared"], [sent.app.id, "submitted"]].sort(),
    );
    expect(logged).toEqual([{ reason: "MISREAD", source: "learned" }]);

    const fixed = await fixOtherAnswers(d, first.user.id, {
      applicationId: first.app.id, label: "Favourite colour", kind: "text", was: "Red", answer: input.answer,
      ids: [waiting.app.id, prepared.app.id, sent.app.id, stranger.app.id],
    });
    expect(fixed).toEqual({ fixed: 2, failed: [] });
    expect(signals.map((s) => s.applicationId)).toEqual([waiting.app.id]);
    const report = await getRunReport(t.db, first.user.id, sent.app.id, keyring);
    expect(report?.readable && report.view.filled.map((e) => e.value)).toEqual(["Red"]);
    expect((await listCorrections(t.db, first.user.id, keyring))[0]).toMatchObject({ labelKey: correctionKey("Favourite colour"), values: ["Blue"] });
  });

  it("takes a prepared answer off when it should be blank", async () => {
    const s = await make("prepared", [colour("Red")]);
    const { d } = deps(s.user.id);
    await savePreparedFix(t.db, s.user.id, s.app.id, { label: "Favourite colour", values: ["Red"], at: new Date().toISOString() }, keyring);
    const out = await reportWrongAnswer(d, s.user.id, { applicationId: s.app.id, label: "Favourite colour", answer: { do: "blank" }, reason: "MISREAD", updateSaved: false });
    expect(out).toMatchObject({ ok: true, form: "cleared", next: "BLANK" });
    const report = await getRunReport(t.db, s.user.id, s.app.id, keyring);
    expect(report?.readable && report.view.needsYou.map((e) => [e.label, e.value])).toEqual([["Favourite colour", undefined]]);
    const [row] = await t.db.select().from(preparedApplications).where(eq(preparedApplications.applicationId, s.app.id));
    expect(row).toMatchObject({ needs: ["Favourite colour"], humanTouched: true, autoEligible: false });
  });

  it("updates the saved answer when told to, and keeps no correction over it", async () => {
    const s = await make("prepared", [colour("Red")]);
    const { d } = deps(s.user.id);
    const input = { applicationId: s.app.id, label: "Favourite colour", answer: { do: "answer" as const, values: ["Blue"] }, reason: "OUT_OF_DATE" as const };
    await savePreparedFix(t.db, s.user.id, s.app.id, { label: "Favourite colour", values: ["Red"], at: new Date().toISOString() }, keyring);
    const { saveLearnedAnswers } = await import("./learned-answers");
    await saveLearnedAnswers(t.db, s.user.id, s.app.id, [{ label: "Favourite colour", labelKey: "favourite colour", kind: "text", values: ["Red"] }]);
    await saveRunReport(t.db, { userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount, entries: [colour("Red")] }, keyring);
    expect(await reportWrongAnswer(d, s.user.id, { ...input, updateSaved: true })).toMatchObject({ ok: true, next: "source" });
    expect((await listLearnedAnswers(t.db, s.user.id)).map((a) => a.values)).toEqual([["Blue"]]);
    expect(await listCorrections(t.db, s.user.id, keyring)).toEqual([]);
  });

  it("is refused for someone else's application and in demo mode", async () => {
    const s = await make("waiting", [colour("Red")]);
    const other = await seedApplication(t.db);
    const input = { applicationId: s.app.id, label: "Favourite colour", answer: { do: "ask" as const }, reason: "MISREAD" as const, updateSaved: false };
    expect(await reportWrongAnswer(deps(other.user.id).d, other.user.id, input)).toMatchObject({ ok: false });
    await t.db.insert(userSettings).values({ userId: s.user.id, demoMode: true });
    expect(await reportWrongAnswer(deps(s.user.id).d, s.user.id, input)).toMatchObject({ ok: false, error: "Turn demo mode off to correct answers." });
    expect(await fixOtherAnswers(deps(s.user.id).d, s.user.id, { ...input, kind: "text", was: "Red", ids: [s.app.id] })).toEqual({ fixed: 0, failed: [] });
    expect(await listCorrections(t.db, s.user.id, keyring)).toEqual([]);
  });

  it("says a live form still holds the answer when nothing can replace it", async () => {
    const s = await make("waiting", [colour("Red")]);
    const out = await reportWrongAnswer(deps(s.user.id).d, s.user.id, { applicationId: s.app.id, label: "Favourite colour", answer: { do: "ask" }, reason: "MISREAD", updateSaved: false });
    expect(out).toMatchObject({ ok: true, form: "browser", next: "ASK" });
  });
});

describe("X-ray", () => {
  it("honours corrections", async () => {
    const s = await seedApplication(t.db);
    await requestXray(t.db, s.user.id, s.app.id);
    await finishXray(t.db, s.user.id, s.app.id, { state: "DONE", code: null, coverage: "complete", aiOn: false, questions: [{ label: "Favourite colour", kind: "text", required: true, options: [], multi: false, eeo: false, page: 1, seen: "now" }] } as never);
    const status = async () => (await loadXrayViews(t.db, s.user.id, keyring))[0]?.questions[0]?.status.status;
    await saveCorrection(t.db, s.user.id, base(s.app.id), keyring);
    expect(await status()).toBe("ready");
    await saveCorrection(t.db, s.user.id, base(s.app.id, { effect: "ASK", values: [] }), keyring);
    expect(await status()).toBe("yours");
  });
});
