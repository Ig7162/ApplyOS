import { describe, expect, it } from "vitest";
import { acceptEquivalent, askable, matchEquivalent, parseEquivalenceReply, polarity } from "./option-equivalence";

const yes = { values: ["Yes"], yesNo: true };
const no = { values: ["No"], yesNo: false };

describe("deterministic matching", () => {
  it("reads yes and no sentences", () => {
    const options = ["I am able to do this", "I am not able to do this", "Prefer not to say"];
    expect(matchEquivalent(options, yes)).toBe(options[0]);
    expect(matchEquivalent(options, no)).toBe(options[1]);
    expect(["I will", "I will not", "I do", "I don't", "I have never", "Not sure"].map(polarity)).toEqual([true, false, true, false, false, null]);
  });

  it("needs one hit and an opposite side", () => {
    expect(matchEquivalent(["I am on a visa", "I am a citizen"], yes)).toBeNull();
    expect(matchEquivalent(["I do, remotely", "I do, onsite", "No"], yes)).toBeNull();
  });

  it("ignores punctuation and a leading Yes/No, but not + or #", () => {
    expect(matchEquivalent(["Linked-In", "Indeed"], { values: ["LinkedIn"] })).toBe("Linked-In");
    expect(matchEquivalent(["C#", "C++"], { values: ["C"] })).toBeNull();
  });
});

describe("the model's pick", () => {
  const questions = [{ id: "e1", answer: "Yes", options: ["Sure thing", "I can not"] }];
  const reply = (option: string, confidence = "high") => JSON.stringify({ answers: [{ id: "e1", option, confidence }] });

  it("must be an offered option with high confidence", () => {
    expect(parseEquivalenceReply(reply("Sure thing"), questions)?.get("e1")).toBe("Sure thing");
    expect(parseEquivalenceReply(reply("Sure thing", "medium"), questions)?.size).toBe(0);
    expect(parseEquivalenceReply(reply("Absolutely"), questions)?.size).toBe(0);
    expect(parseEquivalenceReply(reply("NO_MATCH"), questions)?.size).toBe(0);
  });

  it("is checked in code", () => {
    expect(acceptEquivalent({ rule: "relocation", ...yes }, "No, I cannot")).toBe(false);
    expect(acceptEquivalent({ rule: "relocation", ...yes }, "Sure thing")).toBe(false);
    expect(acceptEquivalent({ rule: "relocation", ...yes }, "I will move")).toBe(true);
    expect(acceptEquivalent({ rule: "degree", values: ["Bachelor's Degree"] }, "Master's (MS)")).toBe(false);
    expect(acceptEquivalent({ rule: "degree", values: ["Bachelor's Degree"] }, "BS / Undergraduate")).toBe(true);
    expect(acceptEquivalent({ rule: "school", values: ["University of North Carolina Wilmington"] }, "University of North Carolina Charlotte")).toBe(false);
    expect(acceptEquivalent({ rule: "codingLanguage", values: ["C"] }, "C++")).toBe(false);
    expect(acceptEquivalent({ rule: "country", values: ["US"] }, "Canada")).toBe(false);
  });

  it("is never asked for sensitive rules or long lists", () => {
    for (const rule of ["gpa", "ageEighteen", "sponsorship", "workAuthorization", "salary", "compliance", "past"]) {
      expect(askable({ rule, values: ["x"] }, ["a", "b"]), rule).toBe(false);
    }
    expect(askable({ rule: "source", values: ["x"] }, Array.from({ length: 61 }, (_, i) => `o${i}`))).toBe(false);
  });
});
