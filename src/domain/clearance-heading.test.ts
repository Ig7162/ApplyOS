import { expect, it } from "vitest";

import type { CandidateAnswers } from "./candidate-answers";
import { mapField } from "./form-field-mapping";

it("answers clearance headings with None for a saved no clearance", () => {
  const answers = { fullName: "A B", email: "a@b.test", clearanceLevel: "none" } as CandidateAnswers;
  for (const label of ["Active Security Clearance(s)*", "Current Security Clearance", "Security Clearance Level"]) {
    expect(mapField({ key: "k", label, kind: "select", required: true, options: ["None", "Secret", "Top Secret"] }, answers)).toMatchObject({ kind: "VALUE", value: "None" });
  }
});
