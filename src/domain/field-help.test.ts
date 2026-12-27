import { describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { aiBlockReason, type KnownFacts } from "./ai-answer";
import { sourceLine } from "./answer-source";
import { consentTick } from "./ask-flow";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { helpQuestion, isAgreementLabel } from "./field-help";
import { reportEntry } from "./fill-report";
import { mapField } from "./form-field-mapping";
import { isLearnableQuestion } from "./learned-answers";

const resume = resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] }, work: [], education: [] });
const answers: CandidateAnswers = {
  ...buildCandidateAnswers(resume, {}), setup: setupFactsSchema.parse({}),
  authorizedToWorkInUS: true, requiresSponsorship: false, requiresSponsorshipFuture: false,
  autoESign: true, eSignatureName: "Zelda Quimby", autoAcknowledge: true,
};
const facts: KnownFacts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
const field = (label: string, help: string, kind = "text" as const) => ({ key: "k", label, kind, required: true, help });

const AT_WILL = "I understand that GRVTY is an at-will employer and that either side may end employment. By signing above, I certify that all the information is true and complete.";
const AUTH = "Are you authorized to work in the United States for any employer?";
const VISA = "Will you now or in the future require visa sponsorship?";

describe("help text under a question", () => {
  it("keeps agreement headings from the model", () => {
    for (const label of ["Affirmation*", "Attestation", "Certification*", "Acknowledgement", "Acknowledgment*", "Authorization and Acknowledgement*", "Applicant Acknowledgement"]) {
      expect(isAgreementLabel(label), label).toBe(true);
      expect(aiBlockReason({ label, kind: "text" }, facts), label).toBe("ATTESTATION");
      expect(mapField({ key: "k", label, kind: "text", required: true }, answers).kind, label).toBe("NEEDS_HUMAN");
      expect(isLearnableQuestion({ label, kind: "text" }), label).toBe(false);
    }
    for (const label of ["Certifications", "Work Authorization", "Work Authorisation Status"]) expect(isAgreementLabel(label), label).toBe(false);
  });

  it("is judged by the agreement and private checks", () => {
    expect(aiBlockReason({ label: "Notes", kind: "text", help: AT_WILL }, facts)).toBe("ATTESTATION");
    expect(aiBlockReason({ label: "Security Clearance Type", kind: "text", help: "U.S. citizenship is a basic requirement; please provide the level of U.S. Security Clearance." }, facts)).not.toBeNull();
    expect(aiBlockReason({ label: "Status", kind: "text", help: VISA }, { ...facts, sponsorship: false })).toBe("LEGAL_STATUS");
    expect(aiBlockReason({ label: "Favourite tool", kind: "text", help: "Tell us which one and why. We are an equal opportunity employer." }, facts)).toBeNull();
  });

  it("answers a heading by the one question in its description", () => {
    expect(mapField(field("Employment Eligibility Information*", AUTH), answers)).toMatchObject({ kind: "VALUE", value: "Yes" });
    expect(mapField(field("Visa Requirement Status*", VISA), answers)).toMatchObject({ kind: "VALUE", value: "No" });
    expect(helpQuestion("Answer yes if unsure. Are you authorized to work in the United States?")).toBeNull();
    expect(helpQuestion("Are you over 18? Are you authorized?")).toBeNull();
    expect(mapField(field("Employment Eligibility Information", `By typing your name you accept arbitration. ${AUTH}`), answers).kind).toBe("NEEDS_HUMAN");
  });

  it("never lets an agreement through that the label alone would not", () => {
    for (const label of ["Affirmation*", "Authorization and Acknowledgement*", "Full Name"]) {
      const help = label === "Full Name" ? "By typing your name above you agree to arbitration." : AT_WILL;
      expect(mapField(field(label, help), answers).kind, label).toBe("NEEDS_HUMAN");
    }
    const box = { key: "k", label: "I acknowledge the privacy notice", kind: "checkbox" as const, required: true };
    expect(mapField(box, answers).kind).toBe("VALUE");
    expect(mapField({ ...box, help: AT_WILL }, answers).kind).toBe("NEEDS_HUMAN");
    const entry = reportEntry({ label: "I agree", kind: "checkbox", required: true, outcome: "NEEDS_YOU", source: "none", help: "You also agree to binding arbitration." });
    expect(consentTick(entry)).toBeNull();
  });

  it("shows the question it was read as", () => {
    const entry = reportEntry({ label: "Visa Requirement Status*", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "No", help: VISA });
    expect(entry.help).toBe(VISA);
    expect(sourceLine(entry)).toContain(`Read as: ${VISA}`);
  });
});
