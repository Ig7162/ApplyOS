import { describe, expect, it } from "vitest";
import { commonAnswersSchema, type CommonAnswers } from "@/db/types";
import { ackCategories, chooseAffirmativeOption, classifyAcknowledgment, formatSignatureDate, isBesideSignature } from "./acknowledgments";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers } from "./candidate-answers";
import { buildReportView, reportEntry } from "./fill-report";
import { mapField, type FieldDescriptor, type FieldKind } from "./form-field-mapping";
import { parseProfileForm } from "./profile-form";

const resume = { schemaVersion: 1 as const, basics: { fullName: "Ada Lovelace", email: "a@x.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] };
const answers = (common: Partial<CommonAnswers> = {}) => buildCandidateAnswers(resume, {}, commonAnswersSchema.parse(common));
const off = answers();
const standard = answers({ autoAcknowledge: true });
const arbitration = answers({ autoAcceptArbitration: true });
const both = answers({ autoAcknowledge: true, autoAcceptArbitration: true });
const signer = answers({ autoESign: true, eSignatureName: "Ada Lovelace" });
const NOW = new Date("2026-03-05T02:00:00Z"); // still March 4th in New York

const field = (label: string, kind: FieldKind = "checkbox", extra: Partial<FieldDescriptor> = {}): FieldDescriptor => ({ key: "k", label, kind, required: true, ...extra });

const COMBINED = "Please confirm receipt of the above linked Global Data Privacy Notice and US Arbitration Agreement";
const AI = "I understand that Coinbase may use AI tools to assist in the application and interview process";
const PRIVACY = "Please review and acknowledge Roblox's Job Applicant Privacy Notice*";
const ARBITRATION = "Please review and acknowledge Roblox's Candidate Arbitration Agreement*";
const CERTIFY = "I hereby certify that I have not knowingly withheld any information that might adversely affect…";
const NOTETAKER = "As part of our interview process, we may use AI notetakers to transcribe conversations…";

describe("classifier", () => {
  it.each([
    [AI, ["AI_NOTICE"]],
    [PRIVACY, ["PRIVACY_NOTICE"]],
    [ARBITRATION, ["ARBITRATION"]],
    ["Applicant Arbitration Agreement Acknowledgement", ["ARBITRATION"]],
    [CERTIFY, ["ACCURACY_CERTIFICATION"]],
    [COMBINED, ["PRIVACY_NOTICE", "ARBITRATION"]],
    ["I consent to the processing of my personal data", ["DATA_CONSENT"]],
    ["I authorize a background check", ["BACKGROUND_CHECK_CONSENT"]],
    ["I agree to receive SMS text messages", ["MARKETING_OPT_IN"]],
    ["Send me job alerts", ["MARKETING_OPT_IN"]],
    ["Subscribe to our newsletter", ["MARKETING_OPT_IN"]],
    ["Signature", ["ESIGNATURE"]],
    ["Type your full legal name to sign", ["ESIGNATURE"]],
    ["Electronic signature*", ["ESIGNATURE"]],
  ])("%s", (label, expected) => expect(ackCategories({ label })).toEqual(expected));

  it("leaves ordinary and restrictive questions alone", () => {
    for (const label of [
      "Are you bound by an arbitration agreement?",
      "Which of the following best describes how you use AI tools today?",
      "Are you at least 18 years of age?",
      "I agree to the non-compete and arbitration agreement",
      "I certify that I am authorized to work in the US and this information is accurate",
      "I wish to opt out of the arbitration agreement",
      "Full legal name",
    ]) expect(classifyAcknowledgment({ label })).toBe("OTHER");
  });

  it("treats a notetaker question as consent only when consent is offered", () => {
    expect(classifyAcknowledgment({ label: NOTETAKER, options: ["I consent", "I do not consent"] })).toBe("AI_NOTICE");
    expect(classifyAcknowledgment({ label: NOTETAKER, options: ["Decline", "I have questions"] })).toBe("OTHER");
  });

  it("never picks a declining or marketing option", () => {
    expect(chooseAffirmativeOption(["I do not agree", "I agree"])).toBe(1);
    expect(chooseAffirmativeOption(["No"])).toBeNull();
    expect(chooseAffirmativeOption(["Yes, and send me marketing emails", "No"])).toBeNull();
    expect(chooseAffirmativeOption(["Yes, and send me job alerts", "I acknowledge"])).toBe(1);
  });
});

describe("rule", () => {
  it("leaves everything to the human while the toggles are off", () => {
    for (const label of [AI, PRIVACY, ARBITRATION, CERTIFY, COMBINED]) {
      expect(mapField(field(label), off)).toEqual({ kind: "NEEDS_HUMAN", reason: "UNSUPPORTED_FIELD" });
    }
    expect(mapField(field("Type your full legal name to sign", "text"), off)).toMatchObject({ kind: "NEEDS_HUMAN" });
  });

  it("ticks or picks with the matching toggle only", () => {
    expect(mapField(field(PRIVACY), standard)).toMatchObject({ kind: "VALUE", value: true });
    expect(mapField(field(ARBITRATION), standard)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(field(ARBITRATION), arbitration)).toMatchObject({ kind: "VALUE", value: true });
    expect(mapField(field(AI, "radio", { options: ["I do not agree", "I acknowledge"] }), standard)).toMatchObject({ value: "I acknowledge" });
    expect(mapField(field(AI, "select", { options: ["No", "Yes"] }), standard)).toMatchObject({ value: "Yes" });
    expect(mapField(field(PRIVACY, "combobox"), standard)).toMatchObject({ value: "I acknowledge", choose: "acknowledge" });
  });

  it("needs both toggles for a combined question", () => {
    expect(mapField(field(COMBINED), standard)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(field(COMBINED), arbitration)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(field(COMBINED), both)).toMatchObject({ kind: "VALUE", value: true });
  });

  it("never ticks marketing or a background check", () => {
    const all = answers({ autoAcknowledge: true, autoAcceptArbitration: true, autoESign: true, eSignatureName: "Ada Lovelace" });
    expect(mapField(field("Send me job alerts", "checkbox", { required: false }), all)).toEqual({ kind: "SKIP" });
    expect(mapField(field("I agree to receive marketing communications", "radio", { options: ["Yes", "No"] }), all)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(field("I authorize a background check"), all)).toMatchObject({ kind: "NEEDS_HUMAN" });
  });

  it("signs and dates only with the toggle on and a name saved", () => {
    const sign = field("Electronic signature", "text");
    expect(mapField(sign, signer)).toMatchObject({ kind: "VALUE", value: "Ada Lovelace" });
    expect(mapField(sign, answers({ autoESign: true }))).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(sign, answers({ eSignatureName: "Ada Lovelace" }))).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(field("Date", "text", { besideSignature: true }), signer, null, NOW)).toEqual({ kind: "VALUE", value: "03/04/2026" });
    expect(mapField(field("Today's date (DD/MM/YYYY)", "text"), signer, null, NOW)).toEqual({ kind: "VALUE", value: "04/03/2026" });
    expect(mapField(field("Date", "text"), signer, null, NOW)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(formatSignatureDate("YYYY-MM-DD", NOW)).toBe("2026-03-04");
    expect(isBesideSignature(["Signature", "Date"], 1)).toBe(true);
  });

  it("keeps agreements away from the model", () => {
    const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
    expect(aiBlockReason({ label: "Would you like job alerts?", kind: "radio", options: ["Yes", "No"] }, facts)).toBe("ATTESTATION");
  });
});

describe("report and settings", () => {
  it("lists automatic agreements apart, counted as filled", () => {
    const entry = reportEntry({ label: COMBINED, kind: "checkbox", required: true, outcome: "FILLED", source: "saved_answer" });
    expect(entry).toMatchObject({ outcome: "AUTO_ACK", value: "Acknowledged automatically: Privacy notice, Arbitration agreement" });
    expect(reportEntry(entry)).toEqual(entry);
    const view = buildReportView([entry]);
    expect(view.autoAck).toEqual([entry]);
    expect(view.counts.filled).toBe(1);
    expect(reportEntry({ label: COMBINED, kind: "checkbox", required: true, outcome: "FILLED", source: "page" }).outcome).toBe("FILLED");
  });

  it("defaults off and reads the profile form", () => {
    expect(commonAnswersSchema.parse({})).toMatchObject({ autoAcknowledge: false, autoAcceptArbitration: false, autoESign: false, eSignatureName: null });
    const fd = new FormData();
    for (const [k, v] of Object.entries({ fullName: "Ada", email: "a@x.test", country: "US", autoAcknowledge: "on", autoESign: "on", eSignatureName: "Ada L" })) fd.set(k, v);
    const parsed = parseProfileForm(fd);
    expect(parsed.ok && parsed.value.commonAnswers).toMatchObject({ autoAcknowledge: true, autoAcceptArbitration: false, autoESign: true, eSignatureName: "Ada L" });
  });
});
