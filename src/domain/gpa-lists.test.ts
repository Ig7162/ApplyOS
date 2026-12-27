import { describe, expect, it } from "vitest";

import type { CandidateAnswers } from "./candidate-answers";
import { mapField } from "./form-field-mapping";
import { chooseSavedOption } from "./saved-choice";

const RANGES = ["3.6 - 4.0", "3.1 - 3.5", "3.0 or under"];
const VALUES = ["Not applicable/Do not recall", "4.0 out of 4.0", "3.9 out of 4.0", "3.8 out of 4.0", "3.1 out of 4.0", "3.0 out of 4.0", "Below 3.0 out of 4.0"];
const pick = (options: string[], gpa: string) => options[chooseSavedOption("gpa", options, gpa) ?? -1];

describe("GPA lists", () => {
  it("reads open ends and 'out of 4.0'", () => {
    expect(pick(RANGES, "2.22")).toBe("3.0 or under");
    expect(pick(VALUES, "2.22")).toBe("Below 3.0 out of 4.0");
    for (const [option, gpa] of [["Under 3.0", "2.9"], ["Less than 3.0", "2.9"], ["3.5 or above", "3.5"], ["3.5+", "3.7"]] as const) expect(pick([option, "Other"], gpa)).toBe(option);
  });
  it("rounds down, never up", () => {
    expect(pick(VALUES, "3.87")).toBe("3.8 out of 4.0");
    expect(pick(VALUES, "3.90")).toBe("3.9 out of 4.0");
    expect(pick(VALUES, "3.99")).toBe("3.9 out of 4.0");
    expect(pick(["3.9", "4.0"], "3.85")).toBeUndefined();
  });
  it("leaves a gap to the user", () => {
    expect(pick(RANGES, "3.05")).toBeUndefined();
    expect(pick(RANGES, "3.55")).toBeUndefined();
  });
});

describe("GPA by level", () => {
  const school = (degree: string, gpa: string) => ({ institution: "U", degree, gpa });
  const answers = (education: ReturnType<typeof school>[]) => ({ fullName: "A B", email: "a@b.test", gpa: education[0]?.gpa, history: { work: [], education } }) as CandidateAnswers;
  const map = (label: string, education: ReturnType<typeof school>[]) => mapField({ key: "k", label, kind: "select", required: true, options: VALUES }, answers(education));
  const bs = school("BS Computer Science", "3.87");

  it("picks Not applicable for a level the profile does not have", () => {
    for (const label of ["GPA (Graduate)*", "GPA (Doctorate)*"]) expect(map(label, [bs])).toMatchObject({ kind: "VALUE", value: "Not applicable/Do not recall" });
  });
  it("does not when the profile has that level, no school, or a degree it cannot read", () => {
    expect(map("GPA (Graduate)*", [school("MS Computer Science", "4.0"), bs]).kind).not.toBe("VALUE");
    expect(map("GPA (Graduate)*", []).kind).not.toBe("VALUE");
    expect(map("GPA (Graduate)*", [school("Certificate", "3.0"), bs]).kind).not.toBe("VALUE");
  });
  it("reads the bachelor's entry for undergraduate", () => {
    expect(map("GPA (Undergraduate)*", [school("MS Computer Science", "4.0"), bs])).toMatchObject({ value: "3.8 out of 4.0" });
  });
});
