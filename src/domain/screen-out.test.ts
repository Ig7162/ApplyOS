import { describe, expect, it } from "vitest";
import { aiBlockReason } from "./ai-answer";
import { reportEntry } from "./fill-report";
import { mapField, rulesRecognize, ruleChoice } from "./form-field-mapping";
import { isLearnableQuestion } from "./learned-answers";
import { findPrepared } from "./prepared";

const NOTICE =
  "Selecting 'Yes' to the question will result in your application being automatically screened out for this role. You may opt out of this automated processing or request information about how it was used by contacting the recruiting team.";
const answers = { requiresSponsorship: false, requiresSponsorshipFuture: false, nonCompete: false, willingToRelocate: true, languages: [] } as unknown as Parameters<typeof mapField>[1];
const map = (label: string) => mapField({ key: "f", label, kind: "combobox", required: true }, answers);
const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };

describe("a screen-out notice is never answered from part of its wording", () => {
  // Imitations of the disclaimer alone, with words the keyword rules react to.
  const alone = [NOTICE, `${NOTICE} Applicants who require sponsorship or have a non-compete are affected.`, `${NOTICE} Please answer whether you are willing to relocate.`];

  it("is the user's when the question is not in the label", () => {
    for (const label of alone) {
      expect(map(label), label).toMatchObject({ kind: "NEEDS_HUMAN" });
      expect(ruleChoice({ key: "f", label, kind: "combobox", required: true }, answers), label).toBeNull();
      expect(rulesRecognize({ label, kind: "combobox", required: true }), label).toBe(true);
      expect(aiBlockReason({ label, kind: "select" }, facts), label).toBe("PERSONAL");
      expect(isLearnableQuestion({ label, kind: "select" }), label).toBe(false);
      for (const origin of ["rules", "you", "ai"] as const) {
        expect(findPrepared({ label, kind: "select", options: ["Yes", "No"] }, [{ labelKey: label.toLowerCase(), kind: "select", values: ["No"], origin }]), origin).toBeNull();
      }
    }
  });

  it("answers the question sentence itself when it is there, read whole", () => {
    for (const label of [`${NOTICE} Will you now or in the future require sponsorship for employment visa status?`, `Will you now or in the future require sponsorship for employment visa status? ${NOTICE}`]) {
      expect(map(label), label).toEqual({ kind: "VALUE", value: "No" });
      expect(aiBlockReason({ label, kind: "select" }, facts), label).not.toBeNull();
    }
    const entry = reportEntry({ label: `${NOTICE} Will you now or in the future require sponsorship?`, kind: "combobox", required: true, outcome: "FILLED", source: "saved_answer", value: "No" });
    expect(entry.wording).toContain("require sponsorship?");
  });

  it("leaves a question no rule matches, or two questions", () => {
    expect(map(`${NOTICE} Do you enjoy working with legacy systems?`)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(map(`${NOTICE} Will you require sponsorship? Are you willing to relocate?`)).toMatchObject({ kind: "NEEDS_HUMAN" });
  });
});
