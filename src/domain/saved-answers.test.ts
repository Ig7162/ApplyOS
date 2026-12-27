import { describe, expect, it } from "vitest";
import { aiBlockReason } from "./ai-answer";
import type { CandidateAnswers } from "./candidate-answers";
import { mapField, mapRankedCheckboxes, type FieldDescriptor, type FieldKind } from "./form-field-mapping";
import { pickSavedAnswer, type PickSpec } from "./saved-answers";

const DEADLINE =
  "Do you have an active offer deadline or another recruiting-process deadline we should be aware of? If yes, please share the deadline date and relevant context.";
const LOCATIONS = ["What is your first location preference?*", "Second location preference", "Third location preference*"];
const ENGINEERING = [
  "Please select the top 3 engineer profile types below that are most relevant to your interests, skills and past experiences. First preference:*",
  "Second engineering preference:*",
  "Third engineering preference:*",
];
const OFFICES = ["Chicago", "New York", "Seattle", "South San Francisco HQ", "Remote in Canada", "Remote in the US"];
const TYPES = ["Backend", "Frontend", "Full-stack", "Infrastructure", "Mobile", "ML", "Data", "Security"];

const now = new Date("2026-12-22T12:00:00Z");
const answers: CandidateAnswers = {
  fullName: "Ada",
  email: "ada@example.com",
  locationPreferences: ["NYC", "Raleigh", "Seattle", "Remote"],
  engineeringInterests: ["Fullstack", "Back-end", "Frontend", "Infrastructure"],
  earliestStartDate: "2027-01-04",
  educationEnd: "2026-12",
  offerDeadline: { hasDeadline: false },
};
const field = (label: string, kind: FieldKind = "combobox", options?: string[]): FieldDescriptor => ({ key: "k", label, kind, required: true, ...(options ? { options } : {}) });
const map = (label: string, kind: FieldKind, options?: string[], a: CandidateAnswers = answers) => mapField(field(label, kind, options), a, null, now);

/** The option a combobox would end up with. */
function picked(label: string, options: string[], a: CandidateAnswers = answers): string | null {
  const r = map(label, "combobox", undefined, a);
  if (r.kind !== "VALUE" || !r.pick) return null;
  const i = pickSavedAnswer(r.pick, options);
  return i === null ? null : (options[i] ?? null);
}

describe("offer deadline", () => {
  it("answers No, or Yes with the date and note", () => {
    expect(map(DEADLINE, "textarea")).toEqual({ kind: "VALUE", value: "No" });
    const yes = { ...answers, offerDeadline: { hasDeadline: true, date: "2027-02-01", note: "One offer" } };
    expect(map(DEADLINE, "text", undefined, yes)).toEqual({ kind: "VALUE", value: "Yes \u2014 February 1, 2027. One offer" });
    expect(map(DEADLINE, "select", ["Yes", "No"], yes)).toEqual({ kind: "VALUE", value: "Yes" });
  });
  it("leaves an unset or passed deadline to the human", () => {
    expect(map(DEADLINE, "text", undefined, { ...answers, offerDeadline: undefined })).toMatchObject({ kind: "NEEDS_HUMAN" });
    const passed = { ...answers, offerDeadline: { hasDeadline: true, date: "2026-01-01" } };
    expect(map(DEADLINE, "text", undefined, passed)).toMatchObject({ kind: "NEEDS_HUMAN" });
  });
});

describe("start date", () => {
  const LABEL = "When are you available to start full-time? *";
  it("writes the date into a text box", () => {
    expect(map(LABEL, "text")).toEqual({ kind: "VALUE", value: "January 4, 2027" });
  });
  it.each([
    [["Immediately", "Within 2 weeks", "1-3 months", "3+ months"], "Within 2 weeks"],
    [["December 2026", "January 2027", "Summer 2027"], "January 2027"],
    [["Fall 2026", "Spring 2027", "Summer 2027"], "Spring 2027"],
    [["Immediately", "After graduation (Dec 2026)", "Other"], "After graduation (Dec 2026)"],
    [["After graduation (Dec 2026)", "January 2027", "June 2027 or later"], "January 2027"],
    [["Jan - Mar 2027", "Apr - Jun 2027"], "Jan - Mar 2027"],
  ])("picks from %j", (options, expected) => {
    expect(picked(LABEL, options)).toBe(expected);
    expect(map(LABEL, "select", options)).toEqual({ kind: "VALUE", value: expected });
  });
  it.each([[["Immediately", "3+ months"]], [["December 2026 - February 2027", "January 2027 - June 2027"]], [["Yes", "No"]]])("leaves %j to the human", (options) => {
    expect(map(LABEL, "select", options)).toMatchObject({ kind: "NEEDS_HUMAN" });
  });
});

describe("location preferences", () => {
  it("takes distinct saved offices in order, skipping ones the form lacks", () => {
    expect(LOCATIONS.map((l) => picked(l, OFFICES))).toEqual(["New York", "Seattle", "Remote in the US"]);
    expect(map(LOCATIONS[1] ?? "", "select", OFFICES)).toEqual({ kind: "VALUE", value: "Seattle" });
  });
  it("matches SF to the headquarters only without an exact San Francisco", () => {
    const a = { ...answers, locationPreferences: ["SF"] };
    expect(picked(LOCATIONS[0] ?? "", OFFICES, a)).toBe("South San Francisco HQ");
    expect(picked(LOCATIONS[0] ?? "", ["South San Francisco HQ", "San Francisco"], a)).toBe("San Francisco");
  });
  it("fills remaining choices only when open to any location", () => {
    const one = { ...answers, locationPreferences: ["Seattle", "Seattle"] };
    expect(LOCATIONS.map((l) => picked(l, OFFICES, one))).toEqual(["Seattle", null, null]);
    expect(LOCATIONS.map((l) => picked(l, OFFICES, { ...one, openToAnyLocation: true }))).toEqual(["Seattle", "Chicago", "New York"]);
  });
  it("writes the Nth city into a text box", () => {
    expect(map(LOCATIONS[1] ?? "", "text")).toEqual({ kind: "VALUE", value: "Raleigh" });
  });
  it("needs a saved preference", () => {
    expect(map(LOCATIONS[0] ?? "", "combobox", undefined, { ...answers, locationPreferences: undefined })).toMatchObject({ kind: "NEEDS_HUMAN" });
  });
});

describe("engineering interests", () => {
  it("takes the Nth distinct option, with synonyms", () => {
    expect(ENGINEERING.map((l) => picked(l, TYPES))).toEqual(["Full-stack", "Backend", "Frontend"]);
    expect(ENGINEERING.map((l) => picked(l, ["Server", "Platform", "Product", "Front End"]))).toEqual(["Product", "Server", "Front End"]);
  });
  it("ticks every matching box of a multi-checkbox question", () => {
    const q = { label: "What type of engineering role are you interested in?", required: true, options: ["Product", "Growth", "Infra", "Security", "Data", "AI", "Android", "iOS"] };
    expect(mapRankedCheckboxes(q, answers)).toEqual({ kind: "VALUE", value: ["Product", "Infra"] });
    expect(mapRankedCheckboxes(q, { ...answers, engineeringInterests: ["Mobile", "ML"] })).toEqual({ kind: "VALUE", value: ["AI", "Android", "iOS"] });
    expect(mapRankedCheckboxes(q, { ...answers, engineeringInterests: ["Embedded"] })).toMatchObject({ kind: "NEEDS_HUMAN" });
  });
  it("uses the first match for a single choice", () => {
    expect(picked("What type of engineering role are you interested in?", TYPES)).toBe("Full-stack");
  });
  it("needs a list to rank against", () => {
    const spec: PickSpec = { kind: "engineering", ordinal: 1, saved: ["Backend"] };
    expect(pickSavedAnswer(spec, [])).toBeNull();
  });
});

describe("AI step", () => {
  it("never chooses a ranked preference itself", () => {
    const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
    for (const label of [...LOCATIONS, ...ENGINEERING]) expect(aiBlockReason({ label, kind: "combobox" }, facts)).toBe("NOT_ESTABLISHED");
  });
});
