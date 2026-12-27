import { describe, expect, it } from "vitest";
import { classifyClick, type ClickContext } from "../generic/clicks";
import type { GenericField, PageControl } from "../generic/scan";
import { parseDateValue } from "./date";
import { assignEntries, mapWorkdayField, type WorkdayFieldContext } from "./rules";

const history = {
  work: [
    { company: "Ohanafy", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] },
    { company: "Campus IT", title: "Technician", startDate: "2024-01", endDate: "2025-05", highlights: [] },
  ],
  education: [],
};
const answers = { fullName: "Zelda Quimby", email: "zelda@example.test", country: "US", phone: "+1 910-555-0188", history };
const ctx: WorkdayFieldContext = { answers, eeo: null, step: "my_information", assigned: { experience: new Map([[1, 1]]), education: new Map() } };
const field = (label: string, more: Partial<GenericField> = {}): GenericField => ({ aid: "g1", selector: "s", kind: "text", label, required: true, filled: false, ...more });

describe("Workday rules", () => {
  it("keeps a parsed entry's own job, gives the rest in order and leaves extras without one", () => {
    const panels = [{ index: 1, name: "Campus IT" }, { index: 2, name: "" }, { index: 3, name: "Ghost LLC" }];
    expect([...assignEntries("experience", panels, history, new Map())]).toEqual([[1, 1], [2, 0]]);
  });

  it("answers an entry's fields from its own job and never writes into an extra panel", () => {
    const entry = { section: "experience" as const, index: 1 };
    expect(mapWorkdayField(field("Job Title (Work Experience 1)", { entry }), ctx)).toEqual({ kind: "VALUE", value: "Technician" });
    expect(mapWorkdayField(field("Job Title (Work Experience 2)", { entry: { ...entry, index: 2 }, filled: true }), ctx)).toBe("IGNORE");
    expect(mapWorkdayField(field("I currently work here (Work Experience 1)", { entry, kind: "checkbox" }), ctx)).toBe("IGNORE");
  });

  it("handles phone boxes and the self-identify signature", () => {
    expect(mapWorkdayField(field("Phone Extension", { required: false }), ctx)).toEqual({ kind: "SKIP" });
    expect(mapWorkdayField(field("Phone Number"), ctx)).toEqual({ kind: "VALUE", value: "910-555-0188" });
    expect(mapWorkdayField(field("Name"), { ...ctx, step: "self_identify" })).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(mapWorkdayField(field("First Name"), ctx)).toBeNull();
  });

  it("splits a date without inventing parts", () => {
    expect(parseDateValue("2026-06")).toEqual({ year: "2026", month: "06" });
    expect(parseDateValue("5/2025")).toEqual({ year: "2025", month: "05" });
    expect(parseDateValue("January 4, 2027")).toEqual({ year: "2027", month: "01", day: "04" });
    for (const bad of ["June", "2026-13", "soon", ""]) expect(parseDateValue(bad)).toBeNull();
  });

  it("adds an entry only while the page shows fewer than the profile holds", () => {
    const add: PageControl = { aid: "c", selector: "s", role: "button", text: "Add", type: "button", href: null, region: "main", section: "Work Experience", inForm: false, disabled: false };
    const base: ClickContext = { hasForm: true, entries: { experience: 2, education: 1 }, added: { experience: 0, education: 0 }, existing: { experience: 0, education: 0 } };
    expect(classifyClick(add, base)).toBe("add");
    expect(classifyClick(add, { ...base, existing: { experience: 2, education: 0 } })).toBeNull();
    expect(classifyClick(add, { ...base, added: { experience: 2, education: 0 } })).toBeNull();
    expect(classifyClick({ ...add, section: "Languages" }, base)).toBeNull();
    for (const text of ["Delete", "Submit"]) expect(classifyClick({ ...add, text }, base)).toBeNull();
  });
});

describe("an employer's address and the reason for leaving", () => {
  const details = { key: "k", city: "Raleigh", state: "NC", reasonForLeaving: "Internship ended" };
  const saved = { ...ctx, answers: { ...answers, city: "Wilmington", history: { ...history, work: [history.work[0]!, { ...history.work[1]!, details }] } } };
  const entry = { section: "experience" as const, index: 1 };
  const ask = (label: string, more: Partial<GenericField> = {}) => mapWorkdayField(field(`${label} (Work Experience 1)`, { entry, ...more }), saved);

  it("comes only from what was saved for that job", () => {
    expect(ask("City")).toEqual({ kind: "VALUE", value: "Raleigh" });
    expect(ask("State")).toEqual({ kind: "VALUE", value: "North Carolina", alt: ["NC"] });
    expect(ask("Reason for Leaving")).toEqual({ kind: "VALUE", value: "Internship ended" });
    expect(ask("Zip Code")).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
    expect(ask("Address Line 1", { required: false })).toEqual({ kind: "SKIP" });
    expect(mapWorkdayField(field("City (Work Experience 1)", { entry }), ctx)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });
});
