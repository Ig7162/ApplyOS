import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createAshbyFiller, planAshbyField, readAshbyFields } from "./ashby-filler";
import type { AshbyField } from "./ashby/enumerate";
import { createFakeAshbyPage, educationField, phoneWithTexting, textField, yesNoField, type FakeEl } from "./fake-ashby-page";
import { ANSWERS } from "./practice-forms/candidate";
import type { FillerContext } from "./types";

/** Blocks seen on live Ashby forms that hold several questions in one entry, or a question as long as a paragraph. */
const SCHOOLS = ["University of North Carolina at Chapel Hill", "University of North Carolina Wilmington"];
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 500, optionWaitMs: 300 };

async function run(fields: FakeEl[], answers: CandidateAnswers = ANSWERS) {
  const fake = createFakeAshbyPage(fields);
  const report: FillReportEntry[] = [];
  const ctx: FillerContext = {
    page: fake.page,
    jobUrl: "https://jobs.ashbyhq.com/globex/e32799d2-8ef8-4803-8189-c72514afa816",
    signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null },
    report: (e) => void report.push(e),
  };
  for await (const step of createAshbyFiller(fast).run(ctx)) if (step.kind === "NEEDS_HUMAN" && step.reason === "FINAL_REVIEW") break;
  return { fake, report, value: (label: string) => report.find((e) => e.label === label)?.value };
}

describe("a phone box that also asks to text you", () => {
  const consent = (box: FakeEl) => box.querySelectorAll('input[type="radio"]').filter((r) => r.checked).map((r) => r.attrs.value);

  it("reads the number and the permission as two questions", async () => {
    const fields = await readAshbyFields(createFakeAshbyPage([phoneWithTexting()]).page, true);
    expect(fields.map((f) => [f.label.slice(0, 30), f.kind, f.required])).toEqual([["Phone", "tel", true], ["Check Yes or No to indicate yo", "radio", false]]);
  });

  it("types the number and answers the permission from the saved answer", async () => {
    const box = phoneWithTexting();
    await run([textField("Full Name", true), box]);
    expect(box.querySelector('input[type="tel"]')?.value).toMatch(/910.*555.*0188/);
    expect(consent(box)).toEqual(["given"]);
  });

  it("types the number and leaves the permission alone when nothing is saved", async () => {
    const box = phoneWithTexting();
    await run([textField("Full Name", true), box], { ...ANSWERS, setup: ANSWERS.setup && { ...ANSWERS.setup, textsOk: null } } as CandidateAnswers);
    expect(box.querySelector('input[type="tel"]')?.value).toMatch(/910.*555.*0188/);
    expect(consent(box)).toEqual([]);
  });
});

describe("the Education History block", () => {
  it("reads school, degree, field and dates as questions of their own", async () => {
    const fields = await readAshbyFields(createFakeAshbyPage([educationField(SCHOOLS)]).page, true);
    expect(fields.map((f) => [f.label, f.kind, f.required])).toEqual([
      ["School", "combobox", true], ["Degree", "text", true], ["Field of Study", "text", true],
      ["Start Date Month", "select", true], ["Start Date Year", "select", true], ["End Date Month", "select", true], ["End Date Year", "select", true],
      ["Still Student?", "checkbox", false],
    ]);
  });

  it("fills all of it from the profile", async () => {
    const block = educationField(SCHOOLS);
    const r = await run([textField("Full Name", true), block]);
    expect(block.querySelector('input[role="combobox"]')?.value).toBe("University of North Carolina Wilmington");
    expect(block.querySelectorAll('input[type="text"]').map((i) => i.value)).toEqual(["Bachelor's Degree", "Computer Science"]);
    expect(block.querySelectorAll("select").map((s) => s.value)).toEqual(["8", "2022", "12", "2026"]);
    expect(r.value("End Date Month")).toBe("December");
    expect(block.querySelector('input[type="checkbox"]')?.checked).toBe(false);
  });
});

describe("a question as long as a paragraph", () => {
  const long = `Are you authorized to work lawfully in the United States? ${"This is a very long explanation of the question. ".repeat(14)}`.trim();

  it("does not make the whole form unreadable", async () => {
    const fields = await readAshbyFields(createFakeAshbyPage([textField("Full Name", true), yesNoField(long), yesNoField(long)]).page, true);
    expect(fields).toHaveLength(3);
    expect(new Set(fields.map((f) => f.id)).size).toBe(3);
    expect(fields[1]?.label).toBe(long);
  });
});

describe("date boxes that take only a full date", () => {
  const date = (label: string): AshbyField => ({ id: "d", selector: "#d", label, kind: "date", required: true, filled: false, eeoSection: false });
  const now = new Date("2026-12-27T17:00:00Z");

  it.each(["Graduation Date", "Graduation Date or Anticipated Graduation Date"])("%s: a saved full date, and never a guessed day", (label) => {
    expect(planAshbyField(date(label), { ...ANSWERS, educationEnd: "2026-12-12" }, null, false, now)).toEqual({ do: "text", value: "12/12/2026" });
    expect(planAshbyField(date(label), ANSWERS, null, false, now)).toEqual({ do: "human" });
  });
  it("types a saved start date, and never one that has passed", () => {
    expect(planAshbyField(date("What is your earliest start date?"), ANSWERS, null, false, now)).toEqual({ do: "text", value: "01/11/2027" });
    expect(planAshbyField(date("How soon can you start?"), { ...ANSWERS, earliestStartDate: "2026-06-01" }, null, false, now)).toEqual({ do: "text", value: "12/27/2026", flag: "check" });
  });
  it("leaves any other date to the user", () => {
    expect(planAshbyField(date("Date of your last performance review"), ANSWERS, null, false, now)).toEqual({ do: "human" });
  });
});
