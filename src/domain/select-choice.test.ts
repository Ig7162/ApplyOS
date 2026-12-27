import { describe, expect, it } from "vitest";
import { chooseSelectOption } from "./select-choice";

const degrees = ["Associate of Arts", "Bachelor of Arts", "Master of Arts", "Bachelor of Science"];
const level = { alt: ["Bachelors", "Bachelor"], match: "contains" as const };
const pick = (texts: string[], value: string, label = "Degree Type * (Education 1)") => {
  const at = chooseSelectOption(label, texts, value, level);
  return at === null ? null : texts[at];
};

describe("choosing from a native select", () => {
  it("takes the option named outright", () => {
    expect(pick(degrees, "Bachelor of Science")).toBe("Bachelor of Science");
  });
  it("leaves two degrees of the saved level to the user", () => {
    expect(pick(degrees, "Bachelor's Degree")).toBeNull();
  });
  it("takes the only degree of the saved level", () => {
    expect(pick(["Associate of Arts", "Bachelor of Science"], "Bachelor's Degree")).toBe("Bachelor of Science");
  });
  it("finds nothing in an empty list or one that lacks the answer", () => {
    expect(pick([], "Bachelor's Degree")).toBeNull();
    expect(pick(["Yes", "No"], "Maybe", "Ready?")).toBeNull();
  });
});
