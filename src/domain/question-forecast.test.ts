import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "./candidate-answers";
import { forecastQuestions, MAX_FORECAST, type PastEntry, type PastReport } from "./question-forecast";

const HOST = "https://acme.wd1.myworkdayjobs.com/careers/job/1";
const OTHER_TENANT = "https://globex.wd5.myworkdayjobs.com/careers/job/2";
const answers = buildCandidateAnswers(
  { schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
  {},
);
const asked = (label: string, kind = "text", extra: Partial<PastEntry> = {}): PastEntry => ({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", ...extra });
const report = (entries: PastEntry[], jobUrl = HOST, applicationId = "a1", company = "Acme"): PastReport => ({ applicationId, jobUrl, company, entries });
const run = (history: PastReport[], extra: Partial<Parameters<typeof forecastQuestions>[0]> = {}) =>
  forecastQuestions({ target: { jobUrl: HOST, company: "Acme" }, history, learned: [], answers, ...extra });

describe("question forecast", () => {
  it("lists only what was left to the user and is still unanswered", () => {
    const history = [report([
      asked("Favorite team *", "select"),
      asked("Shirt size", "radio", { outcome: "FILLED", source: "you" }),
      asked("Already automatic", "text", { outcome: "FILLED", source: "profile" }),
      asked("Optional blank", "text", { outcome: "SKIPPED" }),
      asked("First Name"),
      asked("Saved one", "select"),
      asked("On screen now"),
      asked("Resume", "file"),
    ])];
    const learned = [{ id: "1", labelKey: "saved one", kind: "radio" as const, values: ["x"] }];
    expect(run(history, { learned, exclude: new Set(["on screen now"]) }).map((q) => q.labelKey)).toEqual(["favorite team", "shirt size"]);
  });

  it("never offers an input for blocked questions", () => {
    const blocked = [
      asked("Gender", "select"),
      asked("Desired salary"),
      asked("I certify this is true", "radio"),
      asked("Why do you want this role?", "textarea"),
      asked("Signature"),
      asked("Who is your reference?"),
      asked("Start date", "date"),
    ];
    const out = run([report(blocked)]);
    expect(out).toHaveLength(blocked.length);
    expect(out.every((q) => !q.answerable)).toBe(true);
  });

  it("ranks the same host over the same ATS, and ignores other sites and employers", () => {
    const out = run([
      report([asked("Tenant question"), asked("Did you attend a Globex event?")], OTHER_TENANT, "a2", "Globex"),
      report([asked("Host question")]),
      report([asked("Elsewhere")], "https://jobs.lever.co/x/1", "a3"),
    ]);
    expect(out.map((q) => [q.labelKey, q.match])).toEqual([["host question", "host"], ["tenant question", "ats"]]);
  });

  it("caps the list", () => {
    expect(run([report(Array.from({ length: 20 }, (_, i) => asked(`Question ${String.fromCharCode(97 + i)}`)))])).toHaveLength(MAX_FORECAST);
  });
});
