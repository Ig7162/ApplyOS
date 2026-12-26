import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers } from "./candidate-answers";
import { mapField } from "./form-field-mapping";
import { groupHandoffs } from "./handoff-groups";
import { topQuestions } from "./handoff-killer";
import { inlineFix } from "./inline-fix";
import { isOneTimeCodeLabel, scrubLabel } from "./label-safety";
import { isLearnableQuestion } from "./learned-answers";
import { forecastQuestions, siteMatch, type PastReport } from "./question-forecast";
import { hasFillerWording } from "./resume-lint";

const resume: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Ada Byron", email: "ada@example.test", location: { country: "US" }, links: [] },
  work: [{ company: "Initech", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [], skills: [], certifications: [], projects: [],
};
const answers = buildCandidateAnswers(resume, { willingToRelocate: true });
const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
const CODE = "A verification code was sent to ada@example.test. To submit your application, enter the 8-character code";

const left = (label: string, kind = "text") => ({ label, kind, required: true, outcome: "NEEDS_YOU" as const, source: "none" as const });
const report = (id: string, jobUrl: string, company: string, ...labels: string[]): PastReport => ({
  applicationId: id, jobUrl, company, entries: labels.map((l) => left(l)),
});

describe("question forecast on shared ATS hosts", () => {
  const target = { jobUrl: "https://jobs.ashbyhq.com/hedge/1", company: "Hedge" };

  it("treats a board, not the host, as the same site", () => {
    expect(siteMatch(target.jobUrl, "https://jobs.ashbyhq.com/shieldai/2")).toBe("ats");
    expect(siteMatch(target.jobUrl, "https://jobs.ashbyhq.com/Hedge/2")).toBe("host");
    expect(siteMatch("https://jobs.lever.co/acme/1", "https://jobs.lever.co/other/1")).toBe("ats");
    expect(siteMatch("https://boards.greenhouse.io/embed/job_app?for=acme&token=1", "https://job-boards.greenhouse.io/acme/jobs/2")).toBe("host");
    expect(siteMatch("https://boards.greenhouse.io/embed/job_app?for=acme", "https://boards.greenhouse.io/embed/job_app?for=other")).toBe("ats");
    expect(siteMatch("https://a.wd1.myworkdayjobs.com/x", "https://a.wd1.myworkdayjobs.com/y")).toBe("host");
  });

  it("keeps only generic questions from other companies, at most four", () => {
    const out = forecastQuestions({
      target, learned: [], answers: null,
      history: [report("1", "https://jobs.ashbyhq.com/shieldai/2", "Shield AI",
        "Do you know anyone at Shield AI?", "Why defense?", "What is your experience with LLMs?", "What draws you to our mission?",
        "Favorite editor", "Preferred shift", "Typing speed", "Notice period", "Hobby", CODE)],
    });
    expect(out.map((q) => q.label)).toEqual(["Favorite editor", "Preferred shift", "Typing speed", "Notice period"]);
  });
});

describe("personal data and one-time codes in labels", () => {
  it("scrubs emails, phones and links but not year ranges", () => {
    expect(scrubLabel("Write to ada@example.test or +1 (910) 555-0188, see https://x.test/a.")).toBe("Write to [email] or [number], see [link].");
    expect(scrubLabel("Graduating 2026 - 2027?")).toBe("Graduating 2026 - 2027?");
  });

  it("never forecasts, ranks, groups, learns or rule-fills a code prompt", () => {
    expect(isOneTimeCodeLabel(CODE)).toBe(true);
    expect(isOneTimeCodeLabel("Zip code")).toBe(false);
    const history = [report("1", "https://jobs.lever.co/a/1", "A", CODE), report("2", "https://jobs.lever.co/a/2", "A", CODE)];
    expect(forecastQuestions({ target: { jobUrl: "https://jobs.lever.co/a/3", company: "A" }, history, learned: [], answers })).toEqual([]);
    expect(topQuestions({ history, learned: [], answers })).toEqual([]);
    const candidate = (id: string) => ({ applicationId: id, company: "A", role: "R", mode: "waiting" as const, since: new Date(0), entries: [left(CODE)] });
    expect(groupHandoffs([candidate("1"), candidate("2")])).toEqual([]);
    expect(isLearnableQuestion({ label: CODE, kind: "text" })).toBe(false);
    expect(mapField({ key: "k", label: CODE, kind: "text", required: true }, answers).kind).toBe("NEEDS_HUMAN");
  });
});

const yesNoField = (label: string) => ({ key: "k", label, kind: "radio" as const, required: true, options: ["Yes", "No"] });

describe("working model and relocation", () => {
  const MODEL = "The posting states this role's location and working model. Are you willing and able to work under that model?";

  it.each([
    MODEL,
    "Are you comfortable working from our office?",
    "Are you open to a hybrid work model?",
    "Can you work on-site in Austin?",
    "Are you able to work in-office three days a week?",
    "Are you willing to relocate?",
  ])("never asks the model: %s", (label) => {
    expect(aiBlockReason({ label, kind: "radio" }, facts)).not.toBeNull();
    expect(aiBlockReason({ label, kind: "text" }, facts)).not.toBeNull();
  });

  it("answers from the saved office preference or relocation rule, else the human", () => {
    expect(mapField(yesNoField(MODEL), { ...answers, inOfficeOk: "onsite_ok" })).toEqual({ kind: "VALUE", value: "Yes" });
    expect(mapField(yesNoField(MODEL), { ...answers, inOfficeOk: "hybrid_ok" }).kind).toBe("NEEDS_HUMAN");
    expect(mapField(yesNoField("Are you comfortable working from our office?"), { ...answers, inOfficeOk: "remote_only" })).toEqual({ kind: "VALUE", value: "No" });
    expect(mapField(yesNoField("Are you willing to relocate?"), answers)).toEqual({ kind: "VALUE", value: "Yes" });
  });

  it("leaves experience questions alone and keeps the user's own inline answer", () => {
    expect(aiBlockReason({ label: "Do you have experience with hybrid cloud?", kind: "radio" }, facts)).toBeNull();
    expect(isLearnableQuestion({ label: "Are you willing to relocate?", kind: "radio" })).toBe(true);
    expect(inlineFix({ ...left(MODEL, "radio"), options: ["Yes", "No"] })).not.toBeNull();
  });
});

describe("current employee and previously applied", () => {
  const AMAZON = "Are you a current employee with Amazon or any Amazon subsidiary (outside of Twitch)?";

  it.each([AMAZON, "Are you currently a Hedge employee?", "Are you currently employed by Acme Inc.?"])("says No for another employer: %s", (label) => {
    expect(mapField(yesNoField(label), answers)).toEqual({ kind: "VALUE", value: "No" });
  });

  it.each([
    ["Are you currently an Initech employee?", answers],
    [AMAZON, { ...answers, currentCompany: "Amazon Web Services" }],
    [AMAZON, { ...answers, currentCompany: "Twitch" }],
    [AMAZON, { ...answers, currentCompany: undefined, history: undefined }],
    ["Are you currently a government employee?", answers],
    ["Are you a current employee or contractor of Acme?", answers],
    ["Have you previously applied to Acme?", answers],
  ])("leaves it to the user: %s", (label, who) => {
    expect(mapField(yesNoField(label), who).kind).toBe("NEEDS_HUMAN");
  });

  it("is never the model's", () => {
    for (const label of [AMAZON, "Are you currently a Hedge employee?", "Have you previously applied to Acme?"]) {
      expect(aiBlockReason({ label, kind: "radio" }, facts)).not.toBeNull();
    }
  });
});

describe("signature block under a self-identification form", () => {
  it.each(["Name", "Date", "Date *", "Signature date", "Today's Date"])("%s is never fixed inline, learned, grouped or forecast", (label) => {
    const kind = label.startsWith("Name") ? "text" : "date";
    for (const k of ["text", kind]) {
      expect(inlineFix(left(label, k))).toBeNull();
      expect(isLearnableQuestion({ label, kind: k })).toBe(false);
    }
    const history = [report("1", "https://jobs.lever.co/a/1", "A", label), report("2", "https://jobs.lever.co/a/2", "A", label)];
    expect(forecastQuestions({ target: { jobUrl: "https://jobs.lever.co/a/3", company: "A" }, history, learned: [], answers: null })).toEqual([]);
    expect(topQuestions({ history, learned: [], answers: null })).toEqual([]);
    const candidate = (id: string) => ({ applicationId: id, company: "A", role: "R", mode: "waiting" as const, since: new Date(0), entries: [left(label)] });
    expect(groupHandoffs([candidate("1"), candidate("2")])).toEqual([]);
  });

  it("leaves an earliest start date alone", () => {
    expect(inlineFix(left("Earliest start date", "date"))).not.toBeNull();
  });
});

describe("tailored wording", () => {
  it("flags the formula's own words", () => {
    expect(hasFillerWording("Built a tracker, accomplishing full-screen issue tracking")).toBe(true);
    expect(hasFillerWording("Accomplished coverage as measured by tests, by writing Jest suites")).toBe(true);
    expect(hasFillerWording("Built a tracker that shows issues full screen")).toBe(false);
  });
});
