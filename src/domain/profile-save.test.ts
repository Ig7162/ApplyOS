import { describe, expect, it } from "vitest";
import { commonAnswersSchema, EMPTY_SETUP_FACTS, resumeDataSchema } from "@/db/types";
import type { FillReportEntry } from "./fill-report";
import { inlineFix } from "./inline-fix";
import { currentValue, planSave, saveTargetFor, type SaveSources } from "./profile-save";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Jane Doe", email: "jane@example.com", location: { country: "US" } },
  work: [{ company: "Acme Inc", title: "Dev", startDate: "2023-01", endDate: null }],
  education: [{ institution: "State University", endDate: "2024-05" }],
});
const sources: SaveSources = { resume, common: commonAnswersSchema.parse({}), preferences: {}, facts: EMPTY_SETUP_FACTS, private: { clearanceLevel: null } };
const open = (label: string, kind = "text", options?: string[]): FillReportEntry => ({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", ...(options ? { options } : {}) });
const plan = (e: FillReportEntry, value: string, all: FillReportEntry[] = [e]) => {
  const target = saveTargetFor(e, all, sources);
  return target ? planSave(e, target, [value], sources) : null;
};

describe("save for next time", () => {
  it("puts a GPA on the education entry, and lets it be typed", () => {
    expect(plan(open("GPA"), "3.7")).toEqual({ target: { store: "gpa", education: 0 }, value: "3.7" });
    expect(currentValue({ store: "gpa", education: 0 }, sources)).toBeNull();
    expect(inlineFix(open("GPA"))).not.toBeNull();
    expect(inlineFix(open("Street address"))).not.toBeNull();
    expect(inlineFix(open("Reference's street address"))).toBeNull();
  });

  it("maps sponsorship by reading it back, never the wrong way round", () => {
    const radio = (label: string) => open(label, "radio", ["Yes", "No"]);
    expect(plan(radio("Do you require visa sponsorship?"), "No")?.setup).toEqual([{ id: "needsSponsorshipNow", posted: "no" }]);
    const combined = radio("Will you now or in the future require sponsorship?");
    expect(plan(combined, "No")?.setup).toEqual([{ id: "needsSponsorshipNow", posted: "no" }, { id: "needsSponsorshipFuture", posted: "no" }]);
    // A Yes could mean now or later: saving either would be a guess.
    expect(plan(combined, "Yes")).toBeNull();
    expect(plan(radio("Will you require sponsorship in the future?"), "Yes")?.setup).toEqual([{ id: "needsSponsorshipFuture", posted: "yes" }]);
    for (const w of plan(radio("Are you able to work without sponsorship?"), "Yes")?.setup ?? []) expect(w).not.toEqual({ id: "needsSponsorshipNow", posted: "yes" });
  });

  it("keeps a start date typed into a date box", () => {
    expect(plan(open("What is your earliest start date?", "date"), "2027-01-04")?.setup).toEqual([{ id: "earliestStartDate", posted: "2027-01-04" }]);
  });

  it("finds the past employer by the panel's name, and offers nothing when it cannot", () => {
    const reason = open("Reason for leaving (Work Experience 1)");
    const company: FillReportEntry = { label: "Company (Work Experience 1)", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Acme" };
    expect(saveTargetFor(reason, [company, reason], sources)).toEqual({ store: "employer", key: "acme|2023-01", field: "reasonForLeaving" });
    expect(saveTargetFor(reason, [reason], sources)).toBeNull();
  });

  it.each([
    ["Gender", "select"], ["Social Security Number", "text"], ["Date of birth", "date"], ["Have you been convicted of a felony?", "radio"],
    ["Salary history", "text"], ["Current salary", "text"], ["Electronic signature", "text"], ["Password", "password"],
    ["Have you previously worked here?", "radio"], ["Why do you want to work here?", "textarea"], ["If yes, please explain", "text"],
    ["I agree to the terms of use", "checkbox"], ["Do you have any health conditions?", "radio"],
  ])("never offers for %s", (label, kind) => {
    expect(saveTargetFor(open(label, kind, ["Yes", "No"]), [], sources)).toBeNull();
  });
});
