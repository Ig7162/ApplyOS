import { describe, expect, it } from "vitest";
import { employmentAnswer, employmentField, historyInstructionChoice, isHistoryAddInstruction } from "./employment-history";

const LYFT = "Please enter your relevant employment and military service above using the + Add Another Employment link.";

describe("employmentField", () => {
  it("reads Greenhouse's indexed employment ids", () => {
    expect(employmentField("#company-name-0")).toEqual({ part: "company-name", index: 0 });
    expect(employmentField("#start-date-month-2")).toEqual({ part: "start-date-month", index: 2 });
    expect(employmentField("#current-role-1_1")).toEqual({ part: "current-role", index: 1 });
  });
  it("is not the education section or anything else", () => {
    for (const s of ["#school--0", "#start-month--0", "#title", "#question_1", "#job-title-0"]) expect(employmentField(s)).toBeNull();
  });
});

describe("employmentAnswer", () => {
  const past = { company: "Acme", title: "Intern", startDate: "2025-06", endDate: "2025-08", highlights: [] };
  const current = { company: "Globex", title: "Engineer", startDate: "2026-01", endDate: null, highlights: [] };
  it("writes only what the saved job says", () => {
    expect(employmentAnswer("company-name", past)).toBe("Acme");
    expect(employmentAnswer("start-date-month", past)).toBe("June");
    expect(employmentAnswer("start-date-year", past)).toBe("2025");
    expect(employmentAnswer("end-date-month", past)).toBe("August");
    expect(employmentAnswer("current-role", past)).toBeNull();
    expect(employmentAnswer("current-role", current)).toBe(true);
    expect(employmentAnswer("end-date-year", current)).toBeNull();
    expect(employmentAnswer("start-date-month", { ...past, startDate: "" })).toBeNull();
  });
});

describe("the instruction question", () => {
  it("matches only an instruction to add the history with that control", () => {
    expect(isHistoryAddInstruction(LYFT)).toBe(true);
    expect(isHistoryAddInstruction(`${LYFT} *`)).toBe(true);
    expect(isHistoryAddInstruction("Please list your employment history.")).toBe(false);
    expect(isHistoryAddInstruction(`${LYFT.slice(0, -1)} and certify that it is complete and true.`)).toBe(false);
    expect(isHistoryAddInstruction("Have you added your education above using the + Add Another link?")).toBe(false);
  });
  it("answers only when there is one thing to say", () => {
    expect(historyInstructionChoice(["I have added my employment history"])).toBe("I have added my employment history");
    expect(historyInstructionChoice(["Yes", "No"])).toBe("Yes");
    expect(historyInstructionChoice(["No"])).toBeNull();
    expect(historyInstructionChoice(["Not applicable"])).toBeNull();
    expect(historyInstructionChoice(["Done", "I have no employment history"])).toBeNull();
    expect(historyInstructionChoice([])).toBeNull();
  });
});
