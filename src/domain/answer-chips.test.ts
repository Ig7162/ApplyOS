import { describe, expect, it } from "vitest";
import { answerChips, numberPick, showsNumbers, type ChipCard } from "./answer-chips";

const saved = (label: string, values: string[], kind = "text") => ({ labelKey: label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), kind: kind as "text", values });
const text = (label: string, over: Partial<ChipCard> = {}): ChipCard => ({ input: "text", options: [], questions: [{ label, kind: "text" }], profileValue: null, ...over });

describe("answerChips", () => {
  it("offers what the user typed for the same question before, newest first, three at most", () => {
    const past = ["Figma", "VS Code", "vim", "Emacs"].map((v) => saved("What is your favorite editor", [v]));
    expect(answerChips(text("Favorite editor?"), past)).toEqual(["Figma", "VS Code", "vim"]);
    expect(answerChips(text("Favorite language framework?"), past)).toEqual([]);
  });

  it("offers only the form's own options when it has them", () => {
    const card = text("Which team would you join", { input: "select", options: ["Web", "Data"], questions: [{ label: "Which team would you join", kind: "select" }] });
    expect(answerChips(card, [saved("Which team would you join", ["data"], "select"), saved("Which team would you join", ["Security"], "select")])).toEqual(["Data"]);
  });

  it("offers the profile's own value", () => {
    expect(answerChips(text("How did you hear about us", { profileValue: "LinkedIn" }), [])).toEqual(["LinkedIn"]);
  });

  it.each([
    "Gender", "What is your race or ethnicity?", "Do you have a disability?", "Are you a protected veteran?",
    "Desired salary", "Are you a US citizen?", "Security clearance level", "Have you held H-1B status?",
    "Street address", "ZIP code", "Enter the verification code", "I agree to the terms",
  ])("offers nothing for %s", (label) => {
    expect(answerChips(text(label, { profileValue: "x" }), [saved(label, ["x"])])).toEqual([]);
  });

  it("offers nothing if any wording on the card is private, and nothing on ticks and checklists", () => {
    const mixed = text("Favorite editor", { questions: [{ label: "Favorite editor", kind: "text" }, { label: "Desired salary", kind: "text" }] });
    expect(answerChips(mixed, [saved("Favorite editor", ["vim"])])).toEqual([]);
    expect(answerChips(text("Favorite editor", { input: "checklist", options: ["vim"] }), [saved("Favorite editor", ["vim"])])).toEqual([]);
  });
});

describe("numberPick", () => {
  it("picks by place, or the option that is that number", () => {
    expect(numberPick("2", ["Yes", "No"])).toBe("No");
    expect(numberPick("1", ["0", "1", "2"])).toBe("1");
    expect(numberPick("3", ["Yes", "No"])).toBeNull();
    expect(numberPick("0", ["Yes"])).toBeNull();
    expect(numberPick("a", ["Yes"])).toBeNull();
  });

  it("shows the key only where it cannot be read as the answer", () => {
    expect(showsNumbers(["Yes", "No"])).toBe(true);
    expect(showsNumbers(["0", "1", "2"])).toBe(false);
  });
});
