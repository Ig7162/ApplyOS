import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "./candidate-answers";
import { mapField, type FieldDescriptor, type FieldKind } from "./form-field-mapping";

const base: CandidateAnswers = { firstName: "Ada", lastName: "Lovelace", fullName: "Ada Lovelace", email: "ada@example.com" };
const linked: CandidateAnswers = { ...base, portfolioUrl: "https://ada.dev" };
const none: CandidateAnswers = { ...base, noPortfolio: true };
const map = (label: string, answers: CandidateAnswers, kind: FieldKind = "text", over: Partial<FieldDescriptor> = {}) =>
  mapField({ key: "k", label, kind, required: true, ...over }, answers);

const ASKS = [
  "Do you have a portfolio or website?",
  "Do you have a portfolio/website? *",
  "Do you have a personal website?",
  "Do you have an online portfolio?",
  "Do you currently have a portfolio?",
  "Do you have a portfolio website you would like to share?",
  "Do you have a portfolio or website? If so, please share the link.",
];

describe("a yes/no-shaped ask for a portfolio in a text box", () => {
  it.each(ASKS)("gets the saved link: %s", (label) => {
    for (const kind of ["text", "textarea"] as const) {
      expect(map(label, linked, kind)).toMatchObject({ kind: "VALUE", value: "https://ada.dev" });
    }
  });

  it.each(ASKS)("gets No when the user saved that they have none: %s", (label) => {
    expect(map(label, none)).toMatchObject({ kind: "VALUE", value: "No" });
    expect(map(label, none, "textarea", { required: false })).toMatchObject({ kind: "VALUE", value: "No" });
  });

  it("is the user's with neither saved", () => {
    expect(map("Do you have a portfolio or website?", base).kind).toBe("NEEDS_HUMAN");
  });

  it.each([
    "Do you have a portfolio of enterprise clients?",
    "Do you not have a portfolio?",
    "Do you have a website or have you ever built one for our company?",
    "Do you have a portfolio and are you authorized to work in the US?",
    "Have you visited our website?",
    "Do you have any feedback on our website?",
    "Does your current employer have a website?",
  ])("leaves other wordings alone: %s", (label) => {
    for (const answers of [linked, none]) {
      const r = map(label, answers, "textarea");
      expect(r.kind === "VALUE" && (r.value === "https://ada.dev" || r.value === "No")).toBe(false);
    }
  });

  it("answers a Yes/No choice from the saved fact", () => {
    const options = { options: ["Yes", "No"] };
    expect(map("Do you have a portfolio or website?", linked, "radio", options)).toMatchObject({ kind: "VALUE", value: "Yes" });
    expect(map("Do you have a portfolio or website?", none, "select", options)).toMatchObject({ kind: "VALUE", value: "No" });
    expect(map("Do you have a portfolio or website?", base, "radio", options).kind).toBe("NEEDS_HUMAN");
  });

  it("leaves another choice list and a link input as they were", () => {
    const r = map("Do you have a portfolio or website?", linked, "select", { options: ["GitHub", "Behance", "None"] });
    expect(r.kind).toBe("NEEDS_HUMAN");
    expect(map("Do you have a portfolio or website?", none, "url").kind).toBe("NEEDS_HUMAN");
    expect(map("Portfolio URL", linked, "url")).toMatchObject({ value: "https://ada.dev" });
  });
});
