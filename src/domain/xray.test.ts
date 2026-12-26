import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "./candidate-answers";
import {
  cleanQuestion, coverageWords, mergeRemembered, namesCompany, neverRead, questionStatus, summarize, xrayEligible, xrayGate,
  type AnswerContext, type XrayGateRow, type XrayQuestion,
} from "./xray";
import { buildAskBoard, type BoardApp } from "./xray-board";
import { formLine } from "./xray-line";

const answers = buildCandidateAnswers(
  { schemaVersion: 1, basics: { fullName: "Test Person", email: "t@example.com", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
  {},
);
const context = (over: Partial<AnswerContext> = {}): AnswerContext => ({
  answers, learned: [], aiOn: false, hasResume: true, eeoConsented: false, coverMode: "when_required", company: "Acme", ...over,
});
const q = (label: string, over: Partial<XrayQuestion> = {}): XrayQuestion => ({ label, kind: "text", options: [], required: true, page: 1, seen: "now", ...over });

describe("questionStatus", () => {
  it("tells waiting to be read from being read, and names a privacy notice", () => {
    const line = (state: "QUEUED" | "LOOKING") => formLine({ state, code: null, coverage: null, releasedAt: null, summary: summarize([]) }).text;
    expect([line("QUEUED"), line("LOOKING")]).toEqual(["Waiting to read the form", "Reading the form…"]);
    expect(formLine({ state: "DONE", code: "PRIVACY_NOTICE", coverage: "not_readable", releasedAt: new Date(), summary: summarize([]) }).text).toBe("The site asks you to agree to its privacy notice first");
  });

  it("uses the real mapping rules", () => {
    expect(questionStatus(q("First name"), context()).status).toBe("ready");
    expect(questionStatus(q("Email", { kind: "email" }), context()).status).toBe("ready");
    expect(questionStatus(q("Resume/CV", { kind: "file" }), context()).status).toBe("ready");
  });

  it("asks once for what nothing saved answers", () => {
    expect(questionStatus(q("Which shift can you cover?"), context())).toEqual({ status: "ask", scope: "shared" });
    expect(questionStatus(q("How did you learn about Acme?"), context())).toMatchObject({ status: "ask", scope: "company" });
  });

  it("takes a learned answer", () => {
    const learned = [{ labelKey: "which shift can you cover", kind: "text" as const, values: ["Nights"] }];
    expect(questionStatus(q("Which shift can you cover?"), context({ learned: learned as never })).status).toBe("ready");
  });

  it("keeps self-identification, signatures and salary for the user", () => {
    expect(questionStatus(q("Gender", { kind: "select", options: ["Male", "Female"], eeo: true }), context()).status).toBe("yours");
    expect(questionStatus(q("Signature"), context()).status).toBe("yours");
    expect(["yours", "ready"]).toContain(questionStatus(q("What are your salary expectations?"), context()).status);
    expect(questionStatus(q("What is your security clearance level?"), context({ aiOn: true })).status).toBe("yours");
  });

  it("lets the AI draft an essay, and leaves optional unknowns blank", () => {
    expect(questionStatus(q("Why do you want to work here?", { kind: "textarea" }), context({ aiOn: true })).status).toBe("draft");
    expect(questionStatus(q("Anything else?", { required: false }), context()).status).toBe("skip");
  });

  it("follows the cover letter setting", () => {
    const cover = q("Cover letter", { kind: "file", required: false });
    expect(questionStatus(cover, context()).status).toBe("skip");
    expect(questionStatus(cover, context({ coverMode: "always_when_offered" })).status).toBe("draft");
  });
});

describe("what is stored", () => {
  it("scrubs contact details and drops long option lists", () => {
    const cleaned = cleanQuestion({ label: "Confirm someone@example.com is yours", kind: "text", required: true, page: 1, seen: "now" });
    expect(cleaned?.label).not.toContain("someone@example.com");
    const long = cleanQuestion({ label: "School", kind: "select", required: true, options: Array.from({ length: 500 }, (_, i) => `School ${i}`), page: 1, seen: "now" });
    expect(long?.options).toEqual([]);
    expect(cleaned && "value" in cleaned).toBe(false);
  });

  it("adds remembered questions the look did not see", () => {
    expect(mergeRemembered([q("Shift?")], [q("shift", { seen: "before" }), q("Start city?", { seen: "before" })]).map((x) => x.label)).toEqual(["Shift?", "Start city?"]);
  });
});

describe("which sites and applications", () => {
  it("never reads the forbidden sites", () => {
    for (const url of ["https://www.linkedin.com/jobs/view/1", "https://indeed.com/x", "https://wellfound.com/jobs/1", "https://www.workatastartup.com/jobs/1", "not a url"]) {
      expect(neverRead(url)).toBe(true);
    }
    expect(neverRead("https://jobs.lever.co/acme/1")).toBe(false);
  });

  it("skips fast-lane, retried and started runs", () => {
    const base = { enabled: true, fastLane: false, attemptCount: 0, startedAt: null, url: "https://jobs.lever.co/a/1" };
    expect(xrayEligible(base)).toBe(true);
    for (const off of [{ enabled: false }, { fastLane: true }, { attemptCount: 1 }, { startedAt: new Date() }]) expect(xrayEligible({ ...base, ...off })).toBe(false);
  });
});

describe("xrayGate", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const later = (min: number) => new Date(now.getTime() + min * 60_000);
  const row = (over: Partial<XrayGateRow> = {}): XrayGateRow => ({ state: "DONE", requestedAt: now, waitUntil: later(30), releasedAt: null, ...over });

  it("waits only for something to answer, and never for ever", () => {
    expect(xrayGate(row(), 2, 30, now).action).toBe("wait");
    expect(xrayGate(row(), 0, 30, now).action).toBe("go");
    expect(xrayGate(row(), 2, 0, now).action).toBe("go");
    expect(xrayGate(row(), 2, 30, later(31)).action).toBe("go");
    expect(xrayGate(row({ state: "FAILED" }), 2, 30, now).action).toBe("go");
    expect(xrayGate(row({ state: "LOOKING" }), 0, 30, now).action).toBe("wait");
    expect(xrayGate(row({ state: "QUEUED" }), 0, 30, later(31)).action).toBe("go");
    expect(xrayGate(row({ releasedAt: now }), 2, 30, now)).toEqual({ action: "go", release: false });
  });
});

describe("buildAskBoard", () => {
  const app = (id: string, company: string, questions: XrayQuestion[], at = 0): BoardApp => ({
    applicationId: id, company, role: "Engineer", requestedAt: new Date(at),
    questions: questions.map((question) => ({ question, status: questionStatus(question, context({ company })) })),
  });

  it("asks a shared question once, most blocking first, and keeps employer ones apart", () => {
    const board = buildAskBoard([
      app("1", "Acme", [q("Which shift can you cover?"), q("How did you learn about Acme?")]),
      app("2", "Globex", [q("Which shift can you cover"), q("How did you learn about Globex?"), q("Signature")], 1),
    ]);
    expect(board.ask[0]!.members.map((m) => m.applicationId)).toEqual(["1", "2"]);
    expect(board.ask.filter((a) => a.company).map((a) => a.company).sort()).toEqual(["Acme", "Globex"]);
    expect(board.applications).toBe(2);
    expect(board.yours.map((y) => y.label)).toEqual(["Signature"]);
  });

  it("keeps only options every form offers, and splits forms that share none", () => {
    const pick = (options: string[]) => q("Which office suits you best?", { kind: "select", options });
    const shared = buildAskBoard([app("1", "Acme", [pick(["Austin", "Boston"])]), app("2", "Globex", [pick(["Boston", "Denver"])])]);
    for (const a of shared.ask) expect(a.options).toEqual(["Boston"]);
    const apart = buildAskBoard([app("1", "Acme", [pick(["Austin"])]), app("2", "Globex", [pick(["Denver"])])]);
    expect(apart.ask.length === 2 || apart.ask.length === 0).toBe(true);
  });
});

describe("the row's line", () => {
  const summary = summarize([{ status: "ready" }, { status: "draft" }, { status: "ask", scope: "shared" }, { status: "skip" }]);
  it("says how much is ready", () => {
    expect(formLine({ state: "DONE", code: null, coverage: "complete", releasedAt: null, summary })).toEqual({ text: "Form read: 2 of 3 ready · 1 to answer", waiting: true });
    expect(formLine({ state: "DONE", code: "SIGN_IN", coverage: "not_readable", releasedAt: new Date(), summary: summarize([]) }).text).toBe("The form is behind a sign-in");
    expect(namesCompany("Why Acme Robotics?", "Acme Robotics")).toBe(true);
    expect(coverageWords("first_page", null)).toBe("First page only");
  });
});
