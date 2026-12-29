import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveDemoSettings } from "@/db/demo-mode";
import { listLearnedAnswers } from "@/db/learned-answers";
import { loadPrepared, savePrepared } from "@/db/prepared";
import { cardId, loadDeck } from "@/db/question-deck";
import { recordWaiting } from "@/db/returns";
import { saveRunReport } from "@/db/run-reports";
import { getSetupRecord, saveSetupAnswer } from "@/db/setup-answers";
import { applications, candidateProfiles, formXrays, preparedApplications } from "@/db/schema";
import { resumeDataSchema } from "@/db/types";
import { reportEntry } from "@/domain/fill-report";
import { REJECTED_NOTE } from "@/domain/question-deck";
import { loadDeckView } from "@/lib/deck-view";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";
import { answerDeckAction, getDeckProgressAction, tickDeckAction } from "./actions";

const keyring = { current: parseEeoKey("d".repeat(64)), previous: [] };
const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, broken: "", sent: [] as Array<Record<string, unknown>> }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/report-keyring", () => ({ reportKeyring: () => keyring }));
vi.mock("@/lib/queue-server", () => ({ getRedis: () => ({ get: async () => null, exists: async () => 0 }), getRunQueue: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({
  sendRunSignal: async (_r: unknown, id: string, s: object) => {
    if (id === state.broken) throw new Error("redis down");
    state.sent.push({ ...s, id });
  },
  enqueueApplicationRun: async () => undefined,
  enqueueOrWakeRun: async () => undefined,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => {
  state.sent = [];
  state.broken = "";
});

let n = 0;
type Status = "waiting" | "prepared" | "queued";
interface Ask {
  label: string;
  kind?: string;
  options?: string[];
}

/** One user with one application per entry, each stopped on (or read ahead as asking) its question. */
async function seed(...apps: Array<[Status, Ask]>) {
  const first = await seedApplication(t.db);
  const userId = first.user.id;
  const profileId = first.profile.id;
  const ids: string[] = [];
  for (const [i, [status, ask]] of apps.entries()) {
    let id = first.app.id;
    if (i > 0) {
      n += 1;
      const url = `http://fixtures/deck/${n}`;
      [{ id }] = await t.db
        .insert(applications)
        .values({ userId, candidateProfileId: profileId, jobUrl: url, jobUrlNormalized: url, company: `Co${i}`, role: "Engineer" })
        .returning({ id: applications.id });
    }
    const kind = ask.kind ?? "text";
    ids.push(id);
    if (status === "queued") {
      await t.db.insert(formXrays).values({
        applicationId: id, userId, state: "DONE", coverage: "complete", waitUntil: new Date(Date.now() + 60_000),
        questions: [{ label: ask.label, kind: kind as "text", options: ask.options ?? [], required: true, page: 1, seen: "now" }],
      });
      continue;
    }
    const set = status === "prepared"
      ? { status: "FAILED" as const, failureCode: "PREPARED", failureReason: "Prepared", failedAt: new Date() }
      : { status: "AWAITING_HUMAN" as const, humanActionReason: "UNKNOWN_FIELD" as const, startedAt: new Date(), awaitingHumanSince: new Date() };
    await t.db.update(applications).set(set).where(eq(applications.id, id));
    const entry = reportEntry({ label: ask.label, kind, required: true, outcome: "NEEDS_YOU", source: "none", ...(ask.options ? { options: ask.options } : {}) });
    await saveRunReport(t.db, { userId, applicationId: id, attempt: 0, entries: [entry] }, keyring);
    if (status === "prepared") {
      await savePrepared(t.db, { userId, applicationId: id, attempt: 0, answers: [], needs: [ask.label], notes: [], reason: "UNKNOWN_FIELD", humanTouched: false, tailoredResumeId: null }, keyring);
      await recordWaiting(t.db, userId, id, { reason: "UNKNOWN_FIELD", entries: [entry], keyring });
    }
  }
  state.userId = userId;
  const cards = async () => (await loadDeck(t.db, userId, keyring)).deck;
  return { userId, profileId, ids, cards };
}

const TEAM: Ask = { label: "Preferred team", kind: "select", options: ["Infra", "Web"] };
const statusOf = async (id: string) => (await t.db.select().from(applications).where(eq(applications.id, id)))[0]!;

describe("answerDeckAction", () => {
  it("answers waiting, prepared and read-ahead jobs with one card", async () => {
    const s = await seed(["waiting", TEAM], ["prepared", TEAM], ["queued", TEAM]);
    const deck = await s.cards();
    expect(deck.cards).toMatchObject([{ type: "answer", jobs: 3, finishes: 3 }]);
    const result = await answerDeckAction(cardId(deck.cards[0]!.key), ["Web"]);
    expect(result).toMatchObject({ ok: true, left: [] });
    expect(result.ok && result.touched.sort()).toEqual([...s.ids].sort());
    // The running form is asked to fill it, and to go on once nothing is left.
    expect(state.sent).toMatchObject([{ id: s.ids[0], kind: "FILL_FIELD", values: ["Web"], userId: s.userId, resume: true }]);
    expect((await loadPrepared(t.db, s.userId, s.ids[1]!, keyring))?.answers).toMatchObject([{ values: ["Web"] }]);
    expect((await listLearnedAnswers(t.db, s.userId)).map((a) => a.values)).toEqual([["Web"]]);
    // The prepared one carries on by itself, the read-ahead one is let go.
    expect(await statusOf(s.ids[1]!)).toMatchObject({ status: "QUEUED", autoReturn: true });
    expect((await t.db.select().from(formXrays).where(eq(formXrays.applicationId, s.ids[2]!)))[0]!.releasedAt).not.toBeNull();
    expect(await getDeckProgressAction(s.ids)).toMatchObject({ finishing: 2 });
  });

  it("saves a fact and uses it, under every wording", async () => {
    const s = await seed(["prepared", { label: "GPA" }], ["queued", { label: "What is your cumulative GPA?" }]);
    const [profile] = await t.db.select().from(candidateProfiles).where(eq(candidateProfiles.id, s.profileId));
    const resume = resumeDataSchema.parse(profile!.resumeData);
    await t.db.update(candidateProfiles).set({ resumeData: resumeDataSchema.parse({ ...resume, education: [{ institution: "State University" }] }) }).where(eq(candidateProfiles.id, s.profileId));
    const deck = await s.cards();
    expect(deck.cards).toMatchObject([{ type: "fact", title: "Your GPA", jobs: 2 }]);
    expect(await answerDeckAction(cardId(deck.cards[0]!.key), ["lots"])).toMatchObject({ ok: false });
    expect(await answerDeckAction(cardId(deck.cards[0]!.key), ["3.7"])).toMatchObject({ ok: true });
    const [after] = await t.db.select().from(candidateProfiles).where(eq(candidateProfiles.id, s.profileId));
    expect(resumeDataSchema.parse(after!.resumeData).education[0]!.gpa).toBe("3.7");
    expect((await s.cards()).cards).toEqual([]);
  });

  it("saves how the user rates themselves once, and uses it under every wording", async () => {
    const s = await seed(
      ["prepared", { label: "How would you rate your Python skills on a scale of 1 to 5?", kind: "select", options: ["1", "2", "3", "4", "5"] }],
      ["waiting", { label: "Rate your proficiency in Python (1 = beginner, 5 = expert)", kind: "select", options: ["1 - Beginner", "2", "3", "4", "5 - Expert"] }],
      // Its list was never read: the run picks from it.
      ["prepared", { label: "Please rate your Python skills from 1 to 5", kind: "combobox" }],
    );
    const deck = await s.cards();
    expect(deck.cards).toMatchObject([{ type: "fact", jobs: 3, scope: "later" }]);
    expect(await answerDeckAction(cardId(deck.cards[0]!.key), ["6"])).toMatchObject({ ok: false });
    expect(await answerDeckAction(cardId(deck.cards[0]!.key), ["5"])).toMatchObject({ ok: true, left: [] });
    expect((await getSetupRecord(t.db, s.userId, keyring)).facts.ratings).toEqual([{ name: "Python", level: 5 }]);
    expect(state.sent).toMatchObject([{ id: s.ids[1], kind: "FILL_FIELD", values: ["5 - Expert"], resume: true }]);
    // Both prepared ones carry on by themselves, up to the final review like any run.
    expect(await statusOf(s.ids[0]!)).toMatchObject({ status: "QUEUED", autoReturn: true });
    expect(await statusOf(s.ids[2]!)).toMatchObject({ status: "QUEUED", autoReturn: true });
  });

  it("answers a start month for the forms that ask about it, and nothing for one that asks more", async () => {
    const YN = ["Yes", "No"];
    const s = await seed(
      ["prepared", { label: "Will you be available to begin full-time employment in September 2027?*", kind: "radio", options: YN }],
      ["prepared", { label: "Can you start full time in September 2027 in our Houston office?", kind: "radio", options: YN }],
    );
    const card = (await s.cards()).cards.find((c) => c.type === "fact")!;
    expect(await answerDeckAction(cardId(card.key), ["No"])).toMatchObject({ ok: true, touched: [s.ids[0]] });
    expect((await getSetupRecord(t.db, s.userId, keyring)).facts.startMonths).toEqual([{ month: "2027-09", fullTime: true, yes: false }]);
    expect(await statusOf(s.ids[1]!)).toMatchObject({ status: "FAILED" });
    expect((await s.cards()).cards.map((c) => c.members[0]!.applicationId)).toEqual([s.ids[1]]);
  });

  it("leaves a form that cannot take the answer open for that job only", async () => {
    const s = await seed(["prepared", { ...TEAM, options: ["Infra"] }], ["prepared", { ...TEAM, options: ["Data"] }]);
    const deck = await s.cards();
    const result = await answerDeckAction(cardId(deck.cards[0]!.key), ["Infra"]);
    expect(result).toMatchObject({ ok: true, touched: [s.ids[0]], left: ["Co1"] });
    expect((await s.cards()).cards).toMatchObject([{ jobs: 1, members: [{ applicationId: s.ids[1] }] }]);
  });

  it("reopens what the site refused, for that job only", async () => {
    const s = await seed(["prepared", TEAM], ["prepared", TEAM]);
    await t.db
      .update(preparedApplications)
      .set({ waiting: { v: 1, parkedAt: new Date().toISOString(), asked: [], returned: ["Preferred team"], refused: ["Preferred team"], wall: false } })
      .where(eq(preparedApplications.applicationId, s.ids[0]!));
    // Listed as refused, but the user never answered it: still the one question.
    expect((await s.cards()).cards).toMatchObject([{ jobs: 2, note: undefined }]);
    const tried = { ...reportEntry({ label: TEAM.label, kind: "select", required: true, outcome: "NEEDS_YOU", source: "none", options: TEAM.options }), fix: { state: "FAILED" as const, at: new Date().toISOString() } };
    await saveRunReport(t.db, { userId: s.userId, applicationId: s.ids[0]!, attempt: 0, entries: [tried] }, keyring);
    const deck = await s.cards();
    expect(deck.cards).toHaveLength(2);
    expect(deck.cards.find((c) => c.note === REJECTED_NOTE)?.members.map((m) => m.applicationId)).toEqual([s.ids[0]]);
  });

  const SMS: Ask = { label: "We may use SMS during the hiring process. Do you give us permission to text you? (required)", kind: "radio", options: ["Yes", "No"] };

  it("asks the texting fact while unset, and nothing once /setup answers it", async () => {
    const s = await seed(["prepared", SMS], ["prepared", TEAM]);
    await t.db
      .update(preparedApplications)
      .set({ waiting: { v: 1, parkedAt: new Date().toISOString(), asked: [{ label: SMS.label, readyThen: false }], returned: [], refused: [SMS.label], wall: false } })
      .where(eq(preparedApplications.applicationId, s.ids[0]!));
    expect((await s.cards()).cards.find((c) => c.members[0]!.applicationId === s.ids[0])).toMatchObject({ type: "fact", note: undefined, finishes: 1 });
    expect(await saveSetupAnswer(t.db, s.userId, "textsOk", ["no"], keyring)).toMatchObject({ ok: true });
    expect((await s.cards()).cards).toMatchObject([{ members: [{ applicationId: s.ids[1] }] }]);
  });

  it("counts a job as one question from done once the rest is covered, but keeps an open form's", async () => {
    const s = await seed(["prepared", SMS], ["waiting", SMS]);
    const entries = [SMS, TEAM].map((a) => reportEntry({ label: a.label, kind: a.kind!, required: true, outcome: "NEEDS_YOU", source: "none", options: a.options }));
    await saveRunReport(t.db, { userId: s.userId, applicationId: s.ids[0]!, attempt: 0, entries }, keyring);
    await saveSetupAnswer(t.db, s.userId, "textsOk", ["no"], keyring);
    const deck = await s.cards();
    const byJob = deck.cards.map((c) => c.members.map((m) => [m.applicationId, m.item.label]));
    expect(byJob).toContainEqual([[s.ids[0], TEAM.label]]);
    expect(byJob).toContainEqual([[s.ids[1], SMS.label]]);
    expect(deck.cards.find((c) => c.title === TEAM.label)).toMatchObject({ finishes: 1 });
  });

  it("shows what this attempt said instead of calling an unanswered question refused", async () => {
    const note = "Your profile says Bachelor's. Which one is it?";
    const degree = { label: "Degree", kind: "select", options: ["Bachelor of Arts", "Bachelor of Science"] };
    const s = await seed(["waiting", degree]);
    const entry = reportEntry({ ...degree, required: true, outcome: "NEEDS_YOU", source: "none", note });
    await saveRunReport(t.db, { userId: s.userId, applicationId: s.ids[0]!, attempt: 0, entries: [entry] }, keyring);
    await t.db.insert(preparedApplications).values({
      applicationId: s.ids[0]!, userId: s.userId, attempt: 0, needs: ["Degree"], notes: [], humanTouched: false, autoEligible: false, reason: "UNKNOWN_FIELD",
      waiting: { v: 1, parkedAt: new Date().toISOString(), asked: [], returned: ["Degree"], refused: [], wall: false },
    });
    expect((await s.cards()).cards).toMatchObject([{ note }]);
  });

  it("does nothing for another user, and nothing in demo mode", async () => {
    const a = await seed(["waiting", TEAM]);
    const id = cardId((await a.cards()).cards[0]!.key);
    const b = await seed(["waiting", { label: "Something else" }]);
    expect(await answerDeckAction(id, ["Web"])).toMatchObject({ ok: false, error: "That question isn't waiting any more." });
    expect(await getDeckProgressAction(a.ids)).toEqual({ finishing: 0, ready: 0, submitted: 0 });
    state.userId = a.userId;
    await saveDemoSettings(t.db, a.userId, { on: true });
    expect(await answerDeckAction(id, ["Web"])).toMatchObject({ ok: false });
    expect(await tickDeckAction(id)).toMatchObject({ ok: false });
    expect(state.sent).toEqual([]);
    const view = await loadDeckView(t.db, a.userId, keyring);
    expect(view).toMatchObject({ demo: true, cards: [{ id }] });
    expect(view.cards[0]).not.toHaveProperty("offer");
    expect(b.userId).not.toBe(a.userId);
  });

  it("says so when nothing could be sent", async () => {
    const s = await seed(["waiting", TEAM]);
    state.broken = s.ids[0]!;
    expect(await answerDeckAction(cardId((await s.cards()).cards[0]!.key), ["Web"])).toMatchObject({ ok: false });
  });

  it("ticks a consent box only on the form it is worded for", async () => {
    const box = { label: "I certify that the information above is accurate", kind: "checkbox" };
    const s = await seed(["waiting", box]);
    const deck = await s.cards();
    expect(deck.cards).toMatchObject([{ type: "consent" }]);
    expect(await answerDeckAction(cardId(deck.cards[0]!.key), ["I agree"])).toMatchObject({ ok: false });
    expect(await tickDeckAction(cardId(deck.cards[0]!.key))).toMatchObject({ ok: true, touched: [s.ids[0]] });
    expect(state.sent).toMatchObject([{ kind: "FILL_FIELD", fieldKind: "checkbox", resume: true }]);
  });

  it("lists sign-ins as walls, not questions", async () => {
    const s = await seed(["waiting", TEAM]);
    await t.db.update(applications).set({ humanActionReason: "LOGIN_REQUIRED" }).where(eq(applications.id, s.ids[0]!));
    const deck = await s.cards();
    expect(deck.walls).toMatchObject([{ site: "fixtures", jobs: [{ applicationId: s.ids[0] }] }]);
    expect(deck.finishable).toBe(0);
  });
});
