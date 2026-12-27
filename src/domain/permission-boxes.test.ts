import { describe, expect, it } from "vitest";

import { ackCategories, isPureCertification } from "./acknowledgments";
import type { CandidateAnswers } from "./candidate-answers";
import { mapAcknowledgment } from "./form-field-mapping";

const on = { fullName: "A B", email: "a@b.test", autoAcknowledge: true, autoCertify: true } as CandidateAnswers;
const HELP =
  "I hereby certify that all information I have provided in this application is true, complete and correct to the best of my knowledge. I understand that any misrepresentation, omission or falsification may disqualify me from further consideration for employment or may result in termination of employment if discovered at a later time.";
const box = (label: string, extra: object = {}, a = on) => mapAcknowledgment({ label, kind: "checkbox", required: true, ...extra }, a);

describe("terms box", () => {
  it("is the terms permission's, only when plain", () => {
    for (const label of ["I agree with the terms and conditions", "I agree to the Terms of Use*", "I have read and accept the terms and conditions"]) expect(box(label)).toMatchObject({ kind: "VALUE", value: true });
    expect(box("I agree with the terms and conditions", {}, { ...on, autoAcknowledge: false })).toMatchObject({ kind: "NEEDS_HUMAN" });
    for (const label of ["I agree with the terms and conditions and the arbitration agreement", "I agree to the terms and to receive marketing", "I agree with the terms and conditions, and authorize a background check"])
      expect(box(label)?.kind).not.toBe("VALUE");
    expect(ackCategories({ label: "What are your salary terms and conditions?" })).toEqual([]);
  });
});

describe("'I Acknowledge' beside a certification", () => {
  it("is the accuracy permission when the whole text says only that", () => {
    expect(box("I Acknowledge", { help: HELP })).toMatchObject({ kind: "VALUE", value: true, ack: ["ACCURACY_CERTIFICATION"] });
    expect(box("I Acknowledge", { help: HELP }, { ...on, autoCertify: false })).toMatchObject({ kind: "NEEDS_HUMAN" });
  });
  it.each([
    " I understand that my employment is at will.",
    " I authorize the company to conduct a background check.",
    " I release the company from all liability.",
    " I agree to binding arbitration.",
    " I understand my employment may be terminated at any time.",
    " I agree to be contacted by text.",
  ])("stays the user's with more in it: %s", (more) => {
    expect(isPureCertification(HELP + more)).toBe(false);
    expect(box("I Acknowledge", { help: HELP + more })?.kind).not.toBe("VALUE");
  });
  it("needs the whole text", () => {
    expect(box("I Acknowledge", { help: `${HELP} ${"I understand that any false statement may disqualify me. ".repeat(40)}`.slice(0, 2000) })?.kind).not.toBe("VALUE");
  });
});
