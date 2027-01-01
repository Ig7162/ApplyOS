import { describe, expect, it } from "vitest";
import { reportEntry } from "./fill-report";
import { sentAnswers, sentResumeKey } from "./sent-record";

const entry = (over: Partial<Parameters<typeof reportEntry>[0]>) =>
  reportEntry({ label: "Question", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Yes", ...over });

describe("sentAnswers", () => {
  it("keeps what ApplyOS filled and what the user gave", () => {
    const out = sentAnswers([
      entry({ label: "School", value: "UNCW" }),
      entry({ label: "Why us?", kind: "textarea", outcome: "AI_DRAFT", source: "ai", value: "Because." }),
      entry({ label: "Shirt size", source: "you", value: "M" }),
    ]);
    expect(out.answers).toEqual([{ label: "School", value: "UNCW" }, { label: "Why us?", value: "Because." }, { label: "Shirt size", value: "M" }]);
    expect(out.byHand).toEqual([]);
  });

  it("never keeps self-identification, passwords, signatures or private screening", () => {
    const out = sentAnswers([
      entry({ label: "Gender", source: "eeo", value: "Decline" }),
      entry({ label: "Disability status", value: "No" }),
      entry({ label: "Date of birth", value: "2000-01-01" }),
      entry({ label: "Password", kind: "password", value: "x" }),
      entry({ label: "Social Security Number", value: "123" }),
      entry({ label: "Name", signed: true, value: "Isa G" }),
    ]);
    expect(out).toEqual({ answers: [], byHand: [] });
  });

  it("lists a required question left to the user without a value, and drops what was skipped", () => {
    const out = sentAnswers([
      entry({ label: "Essay", outcome: "NEEDS_YOU", source: "none", value: undefined }),
      entry({ label: "Optional thing", required: false, outcome: "SKIPPED", source: "none", value: undefined }),
    ]);
    expect(out).toEqual({ answers: [], byHand: ["Essay"] });
  });

  it("lists a private screening question without its answer", () => {
    expect(sentAnswers([entry({ label: "Have you ever held an H-1B visa?", value: "No" })]).answers).toEqual([{ label: "Have you ever held an H-1B visa?" }]);
  });

  it("finds the file that went up", () => {
    const resume = entry({ label: "Resume", kind: "file", value: "a.pdf", from: { file: { tailored: true, key: "resumes/u/k.pdf" } } });
    expect(sentResumeKey([entry({}), resume])).toEqual({ key: "resumes/u/k.pdf", tailored: true });
    expect(sentResumeKey([entry({})])).toBeNull();
  });
});
