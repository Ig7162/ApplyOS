import { describe, expect, it } from "vitest";
import { mayAcceptTerms } from "@/worker/automation/workday-auth";
import { ackCategories } from "./acknowledgments";
import { aiBlockReason } from "./ai-answer";
import { evaluateAutoSubmit, type GateInput } from "./auto-submit-gate";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { reportEntry } from "./fill-report";
import { mapField, type FieldDescriptor } from "./form-field-mapping";
import { resumeDataSchema } from "@/db/types";

const MONGODB = "By checking this box, I consent to MongoDB collecting, storing, and processing my responses to the demographic data surveys above.*";

const base = buildCandidateAnswers(
  resumeDataSchema.parse({ schemaVersion: 1, basics: { fullName: "Ada Lovelace", email: "ada@example.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] }),
  {},
);
const on: CandidateAnswers = { ...base, autoDemographicConsent: true };
const everythingElse: CandidateAnswers = { ...base, autoAcknowledge: true, autoCertify: true, autoAcceptArbitration: true, autoESign: true, eSignatureName: "Ada Lovelace", futureOpportunities: true };
const box = (label: string, over: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ key: "#c", label, kind: "checkbox", required: true, ...over });
const ticked = { kind: "VALUE", value: true, ack: ["DEMOGRAPHIC_CONSENT"] };

describe("demographic-data consent", () => {
  it.each([
    MONGODB,
    "I consent to Acme processing my demographic information.",
    "I consent to the collection, storage and processing of my responses to the voluntary self-identification questions above",
    "I agree to Acme Inc. collecting and using my demographic data",
    "I hereby consent to the processing of my diversity survey responses by Acme",
    "By selecting this box, I consent to Acme and its affiliates storing my answers to the EEO questionnaire",
    "I consent to my responses to the demographic survey being collected and processed by Acme",
    "I authorize Acme to retain my self-identification information",
    "Please check this box to consent to our collecting my answers to the diversity and inclusion survey for diversity reporting purposes",
  ])("ticks only under its own permission: %s", (label) => {
    expect(mapField(box(label), on)).toEqual(ticked);
    expect(mapField(box(label, { eeoSection: true }), on)).toEqual(ticked);
    expect(mapField(box(label), base).kind).toBe("NEEDS_HUMAN");
    expect(mapField(box(label), everythingElse).kind).toBe("NEEDS_HUMAN");
    expect(mayAcceptTerms(label, { ...everythingElse, autoDemographicConsent: true })).toBe(false);
    expect(aiBlockReason({ label, kind: "checkbox" }, { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true })).not.toBeNull();
  });

  it.each([
    "Gender",
    "I identify as a protected veteran",
    "I consent to disclose my disability status",
    "I decline to self-identify",
    "I do not consent to Acme processing my demographic data",
    "I consent to Acme not processing my demographic data",
    "Check this box to opt out of Acme processing my demographic survey responses",
    "I withdraw my consent to the processing of my demographic data",
    "I consent to Acme sharing my demographic survey responses with third parties",
    "I consent to Acme collecting and selling my demographic data",
    "I consent to Acme and its marketing partners processing my demographic data",
    "I consent to Acme processing my demographic data and to receiving marketing emails",
    "I consent to Acme processing my demographic data and running a background check",
    "I consent to Acme processing my demographic survey responses and agree to the arbitration agreement",
    "I consent to Acme processing my demographic data for advertising purposes",
    "What is your race? I consent to processing my demographic data",
    "I consent to the processing of my personal data",
    "Do you identify as LGBTQ+?",
  ])("never matches: %s", (label) => {
    expect(ackCategories({ label })).not.toContain("DEMOGRAPHIC_CONSENT");
    const result = mapField(box(label), { ...everythingElse, autoDemographicConsent: true });
    expect("ack" in result ? (result.ack ?? []) : []).not.toContain("DEMOGRAPHIC_CONSENT");
  });

  it("picks the consenting choice, never the declining one", () => {
    const choice = box(MONGODB, { kind: "radio", options: ["I decline to self-identify", "I consent"] });
    expect(mapField(choice, on)).toEqual({ kind: "VALUE", value: "I consent", ack: ["DEMOGRAPHIC_CONSENT"] });
    expect(mapField({ ...choice, options: ["I do not consent", "I decline"] }, on).kind).toBe("NEEDS_HUMAN");
  });

  it("is reported as an acknowledgment and does not hold automatic submission", () => {
    const entry = reportEntry({ label: MONGODB, kind: "checkbox", required: true, outcome: "FILLED", source: "eeo" });
    expect(entry).toMatchObject({ outcome: "AUTO_ACK", source: "saved_answer" });
    expect(entry.value).toBeUndefined();
    const input: GateInput = {
      settings: { enabled: true, dailyCap: 10, allowAiEssays: true, blockedCompanies: [] },
      entries: [entry, reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "r.pdf" })],
      page: { captcha: false, loginWall: false, validationErrors: false, fields: [], expectFields: false },
      company: "Acme",
      urls: ["https://job-boards.greenhouse.io/acme/jobs/1"],
      submittedToday: 0,
      humanTouched: false,
      alreadyPressed: false,
      eeoConsented: false, proven: true,
    };
    expect(evaluateAutoSubmit(input, { status: "passed" })).toEqual({ ok: true });
  });
});
