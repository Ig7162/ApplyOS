import { describe, expect, it } from "vitest";

import { followUpAt, followUpGate } from "./follow-up";
import { mapField } from "./form-field-mapping";
import type { CandidateAnswers } from "./candidate-answers";
import { isPrivateScreeningLabel } from "./saved-screening";

const LETTERED = ["(a) U.S. citizen or national", "(b) U.S. lawful permanent resident (green card holder)", "(c) Refugee", "(d) Asylee", "(e) Non-U.S. person", "(f) Other"];
const answers = { fullName: "A B", email: "a@b.test", usCitizen: true } as CandidateAnswers;
const map = (options: string[], a = answers) => mapField({ key: "k", label: "Citizenship Status*", kind: "select", required: true, options }, a);

describe("citizenship status lists", () => {
  it("takes the one citizen option for a saved citizen, however lettered", () => {
    expect(map(LETTERED)).toMatchObject({ kind: "VALUE", value: LETTERED[0] });
    expect(map(["U.S. Citizen", "Lawful Permanent Resident", "Foreign National"])).toMatchObject({ value: "U.S. Citizen" });
  });
  it("leaves it to everyone else, and keeps it private", () => {
    expect(map(LETTERED, { ...answers, usCitizen: false }).kind).not.toBe("VALUE");
    expect(isPrivateScreeningLabel("Citizenship Status*")).toBe(true);
  });
  it("reads the Other follow-ups", () => {
    for (const label of ["If Citizenship Status Other, please explain:*", "If (f) Other, please explain:"]) {
      const fields = [{ label: "Citizenship Status*", kind: "select", options: LETTERED }, { label, kind: "text" }];
      const found = followUpAt(fields, 1);
      expect(found?.condition).toEqual({ on: "other" });
      expect(followUpGate(found!.condition, fields[0], [LETTERED[0]!])).toBe("UNMET");
      expect(followUpGate(found!.condition, fields[0], ["(f) Other"])).toBe("MET");
    }
  });
});
