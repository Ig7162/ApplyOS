import { describe, expect, it } from "vitest";
import { commonAnswersSchema, resumeDataSchema, setupFactsSchema } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers, type CandidateAnswers } from "./candidate-answers";
import { mapField, ruleChoice, rulesRecognize, type FieldDescriptor } from "./form-field-mapping";
import { inlineFix } from "./inline-fix";
import { isLearnableQuestion } from "./learned-answers";
import { permissionState } from "./permissions";
import { emptyParkReason } from "./stop-reason";
import { PRIVACY_GATE_MESSAGE } from "./block-page";
import { catalogIdFor } from "./setup-catalog";
import { isTextingQuestion } from "./texting";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Sam Doe", email: "sam@example.com", location: { country: "US" }, links: [] },
  work: [{ company: "Initech", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
});
const COMMON = commonAnswersSchema.parse({ previouslyEmployedAtEmployer: false, is18OrOlder: true });
const base = buildCandidateAnswers(resume, {}, COMMON);
const saved = (facts: object): CandidateAnswers => ({ ...base, employerName: "Initrode", setup: setupFactsSchema.parse(facts) });

const select = (label: string, options = ["Yes", "No"]): FieldDescriptor => ({ key: "k", label, kind: "combobox", options, required: true });
const box = (label: string, required = true): FieldDescriptor => ({ key: "k", label, kind: "checkbox", required });
const value = (f: FieldDescriptor, a: CandidateAnswers) => {
  const r = mapField(f, a);
  return r.kind === "VALUE" ? r.value : r.kind;
};

describe("legal and government history", () => {
  it.each([
    "Are you now or have you ever been debarred or suspended from participation in government contracting?",
    "Have you ever been retained by the U.S. Government (as a consultant, support contractor or other)?",
    'If your response to the question below is "YES," your employment history will need to be reviewed to determine whether there are any foreign, state or local government laws that may affect your employment.',
    "If you accept a position with GDIT, will you also perform work (paid or unpaid) for any other company or entity?",
    "Have you ever been terminated or asked to resign from a job?",
    "Are you involved in any pending litigation?",
    "Do you have a conflict of interest we should know about?",
  ])("is never the model's: %s", (label) => {
    const q = { label, kind: "radio" as const, options: ["Yes", "No"] };
    expect(aiBlockReason(q, {} as Parameters<typeof aiBlockReason>[1])).not.toBeNull();
    expect(mapField(select(label), saved({})).kind).not.toBe("VALUE");
  });

  it("can be answered by the user once and kept", () => {
    const label = "Are you now or have you ever been debarred or suspended from participation in government contracting?";
    expect(isLearnableQuestion({ label, kind: "radio" })).toBe(true);
    expect(inlineFix({ label, kind: "radio", outcome: "NEEDS_YOU", required: true, options: ["Yes", "No"] } as Parameters<typeof inlineFix>[0])).not.toBeNull();
  });

  it("uses the saved fact, and only that", () => {
    const government = "Have you ever worked for the U.S. government?";
    expect(value(select(government), saved({ workedForGovernment: false }))).toBe("No");
    // "No former employer of this name" is not an answer to government service.
    expect(mapField(select(government), saved({})).kind).not.toBe("VALUE");
    expect(value(select("Are you now or have you ever been debarred or suspended from government contracting?"), saved({ debarred: false }))).toBe("No");
    expect(value(select("Will you keep other paid work after starting?"), saved({ otherPaidWork: true }))).toBe("Yes");
  });
});

describe("text messages", () => {
  const PLAIN = "We may use SMS during the hiring process. Do you give us permission to text you? (required)";
  const NOVA = "By selecting YES, I consent to receive recruiting SMS messages from Nova Biomedical at the phone number provided above.*";
  const GDIT =
    "I consent to receive telephone calls and/or text messages from GDIT to any and all phone numbers I have provided, for the purpose of any matter regarding my employment, including calls made with an automatic telephone dialing system or prerecorded messages.";
  const WIDER = [
    GDIT,
    "Do you consent to receive marketing text messages from us?",
    "Do you agree to receive calls and SMS messages about your application?",
    "May we text you about future employment opportunities? By selecting yes you consent to SMS.",
    "I consent to receive text messages from Initrode and its third-party partners about my application.",
    "Do you consent to receive text messages from us?",
  ];

  it.each([PLAIN, NOVA])("a saved answer settles a recruiting wording: %s", (label) => {
    expect(value(select(label), saved({ textsOk: true }))).toBe("Yes");
    expect(value(select(label), saved({ textsOk: false }))).toBe("No");
    expect(mapField(select(label), saved({})).kind).not.toBe("VALUE");
    expect(catalogIdFor(select(label), { facts: setupFactsSchema.parse({}), certificationNames: [] })).toBe("textsOk");
  });

  it.each(WIDER)("a saved Yes does not reach: %s", (label) => {
    expect(isTextingQuestion(label)).toBe(true);
    expect(mapField(select(label), saved({ textsOk: true })).kind).not.toBe("VALUE");
    expect(value(select(label), saved({ textsOk: false }))).toBe("No");
    expect(ruleChoice(select(label), saved({ textsOk: true }))).toBeNull();
  });

  it.each([
    "I agree to the Terms of Use and consent to receive recruiting SMS messages about my application.",
    "I certify my application is accurate and consent to recruiting text messages.",
  ])("leaves a bundled agreement to the user, whatever is saved: %s", (label) => {
    for (const textsOk of [true, false]) expect(mapField(box(label), { ...saved({ textsOk }), autoAcknowledge: true }).kind).toBe("NEEDS_HUMAN");
  });

  it("leaves a reversed wording to the user", () => {
    const label = "Would you like to opt out of SMS messages about your application? Do you consent?";
    expect(mapField(select(label), saved({ textsOk: false })).kind).not.toBe("VALUE");
  });

  it("ticks a lone box only for a limited recruiting consent and a saved Yes", () => {
    const lone = "I consent to receive recruiting SMS messages about my application.";
    expect(value(box(lone), saved({ textsOk: true }))).toBe(true);
    expect(value(box(lone, false), saved({ textsOk: false }))).not.toBe(true);
    expect(mapField(box(lone, false), saved({ textsOk: false })).kind).toBe("SKIP");
    expect(mapField(box(lone), saved({ textsOk: false })).kind).toBe("NEEDS_HUMAN");
    expect(mapField(box(GDIT), saved({ textsOk: true })).kind).toBe("NEEDS_HUMAN");
    // The general acknowledgment opt-ins never cover it.
    expect(mapField(box(lone), { ...saved({}), autoAcknowledge: true }).kind).toBe("NEEDS_HUMAN");
  });

  it("is never the model's, and no rule-less wording", () => {
    expect(aiBlockReason({ label: PLAIN, kind: "radio", options: ["Yes", "No"] }, {} as Parameters<typeof aiBlockReason>[1])).not.toBeNull();
    expect(rulesRecognize(select(NOVA))).toBe(true);
    expect(isTextingQuestion("Do you have experience with SMS gateways?")).toBe(false);
  });
});

describe("privacy notice permission", () => {
  it("says why a parked application stopped", () => {
    expect(emptyParkReason({ reason: "UNKNOWN_FIELD", filled: 0, needs: 0, notes: [PRIVACY_GATE_MESSAGE] })).toBe("Agree to the site's privacy notice first");
  });

  it("is its own switch", () => {
    const on = { on: true, at: "2026-12-26T00:00:00.000Z" };
    expect(permissionState("privacyGate", COMMON, { terms: on, demographics: on }).on).toBe(false);
    expect(permissionState("privacyGate", COMMON, { privacyGate: on }).on).toBe(true);
    expect(buildCandidateAnswers(resume, {}, COMMON, { facts: setupFactsSchema.parse({}), private: { clearanceLevel: null }, grants: { terms: on } }).autoPrivacyGate).toBeUndefined();
  });
});
