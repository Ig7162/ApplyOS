import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { isLearnableQuestion } from "./learned-answers";
import { buildCandidateAnswers } from "./candidate-answers";
import {
  aiBlockReason,
  buildAiContext,
  withCorrection,
  buildChoiceMessages,
  buildWriteMessages,
  knownFacts,
  parseChoiceReply,
  parseWriteReply,
  type AiQuestion,
  type KnownFacts,
} from "./ai-answer";

const all: KnownFacts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
const none: KnownFacts = { workAuthorization: false, sponsorship: false, relocation: false, previouslyEmployed: false };

describe("blocklist", () => {
  it.each([
    ["Applicant Arbitration Agreement Acknowledgement", "ATTESTATION"],
    ["I hereby certify that I have not knowingly withheld any information that might adversely affect my chances", "ATTESTATION"],
    ["As part of our interview process, we may use AI notetakers to record and transcribe interviews.", "ATTESTATION"],
    ["Do you currently hold an active US security clearance?", "CLEARANCE"],
    ["Are you comfortable with the compensation range advertised for this role?", "COMPENSATION"],
    ["What are your salary expectations?", "COMPENSATION"],
    ["Would $90,000 work for you?", "COMPENSATION"],
    ["Signature", "ATTESTATION"],
    ["Please confirm you have read our Candidate Privacy Policy", "ATTESTATION"],
    ["Do you consent to a background check?", "ATTESTATION"],
    ["Are you a protected veteran?", "EEO"],
    ["What is your gender?", "EEO"],
    ["Are you at least 18 years of age?", "EEO"],
    ["Are you a U.S. citizen?", "LEGAL_STATUS"],
    ["Phone", "PERSONAL"],
    ["Street address", "PERSONAL"],
    ["LinkedIn Profile", "PERSONAL"],
    ["Preferred name", "PERSONAL"],
    ["When can you start a new role?", "DATE"],
  ])("%s -> %s", (label, reason) => {
    expect(aiBlockReason({ label, kind: "textarea" }, all)).toBe(reason);
  });

  it.each([
    "Why do you want to work at Affirm?",
    "Tell us about your favorite project.",
    "Are you comfortable with the travel % for this role?",
    "How did you hear about this job?",
    "What is the name of a tool you enjoy using?",
    "Describe the design of a system you built.",
  ])("allows %s", (label) => {
    expect(aiBlockReason({ label, kind: "textarea" }, all)).toBeNull();
  });

  it("reads the options too, and blocks lone checkboxes and self-ID sections", () => {
    expect(aiBlockReason({ label: "Please review", kind: "select", options: ["I agree", "I do not agree"] }, all)).toBe("ATTESTATION");
    expect(aiBlockReason({ label: "Select one", kind: "select", options: ["Acknowledge"] }, all)).toBe("ATTESTATION");
    expect(aiBlockReason({ label: "Select one", kind: "select", options: ["Male", "Female"] }, all)).toBe("EEO");
    expect(aiBlockReason({ label: "Select one", kind: "radio", options: ["Yes", "I don't wish to answer"] }, all)).toBe("EEO");
    expect(aiBlockReason({ label: "Keep me posted", kind: "checkbox" }, all)).toBe("CHECKBOX");
    expect(aiBlockReason({ label: "Anything", kind: "text", eeoSection: true }, all)).toBe("EEO");
  });

  it("blocks legal and preference questions the profile does not establish", () => {
    const q = (label: string) => ({ label, kind: "radio" as const, options: ["Yes", "No"] });
    expect(aiBlockReason(q("Are you legally authorized to work in the United States?"), none)).toBe("LEGAL_STATUS");
    expect(aiBlockReason(q("Will you require visa sponsorship?"), none)).toBe("LEGAL_STATUS");
    expect(aiBlockReason(q("Are you willing to relocate?"), none)).toBe("NOT_ESTABLISHED");
    expect(aiBlockReason(q("Have you previously worked at Acme?"), none)).toBe("NOT_ESTABLISHED");
    expect(aiBlockReason(q("Will you require visa sponsorship?"), all)).toBeNull();
  });
});

const choice = (id: string, options: string[], multi = false): AiQuestion => ({ id, label: "Q", kind: multi ? "checkboxes" : "select", required: true, multi, options });
const reply = (items: unknown[]) => JSON.stringify({ answers: items });
const item = (id: string, answer: unknown, confidence = "high") => ({ id, answer, confidence, reason: "r" });

describe("parseChoiceReply", () => {
  const qs = [choice("q1", ["Yes", "No"]), choice("q2", ["Go", "Rust", "C"], true)];

  it("accepts exact options, after trimming, single and multi", () => {
    const got = parseChoiceReply(reply([item("q1", " Yes "), item("q2", ["Go", "C", "Go"], "medium")]), qs);
    expect(got?.get("q1")).toEqual(["Yes"]);
    expect(got?.get("q2")).toEqual(["Go", "C"]);
  });

  it.each([
    ["different case", item("q1", "yes")],
    ["invented option", item("q1", "Maybe")],
    ["low confidence", item("q1", "Yes", "low")],
    ["null", item("q1", null)],
    ["two answers to a single choice", item("q1", ["Yes", "No"])],
    ["extra key", { ...item("q1", "Yes"), extra: 1 }],
    ["missing confidence", { id: "q1", answer: "Yes", reason: "r" }],
    ["unknown id", item("q9", "Yes")],
  ])("rejects %s", (_name, bad) => {
    expect(parseChoiceReply(reply([bad]), qs)?.size).toBe(0);
  });

  it("one invented value spoils a multi answer; a duplicated id is trusted for neither", () => {
    expect(parseChoiceReply(reply([item("q2", ["Go", "Zig"])]), qs)?.size).toBe(0);
    expect(parseChoiceReply(reply([item("q1", "Yes"), item("q1", "No")]), qs)?.size).toBe(0);
  });

  it("unreadable replies and extra top-level keys are null; a code fence is tolerated", () => {
    expect(parseChoiceReply("not json", qs)).toBeNull();
    expect(parseChoiceReply('{"answers":[],"note":"x"}', qs)).toBeNull();
    expect(parseChoiceReply("```json\n" + reply([item("q1", "No")]) + "\n```", qs)?.get("q1")).toEqual(["No"]);
  });
});

const resume: ResumeData = {
  schemaVersion: 1,
  basics: {
    fullName: "Zelda Quimby",
    email: "zelda.q@example.test",
    phone: "910-555-0188",
    summary: "Reach me at zelda.q@example.test or (910) 555-0188.",
    location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" },
    links: [{ label: "GitHub", url: "https://github.com/zq" }],
  },
  work: [{ company: "Acme", title: "Intern", startDate: "2026-06", endDate: null, highlights: ["Built CI"] }],
  education: [{ institution: "UNCW", degree: "BS" }],
  skills: [],
  certifications: [],
  projects: [],
};
const answers = buildCandidateAnswers(resume, { salaryExpectation: { min: 123456, currency: "USD" }, workAuthorization: "US citizen" });
const context = buildAiContext({ resume, answers, job: { company: "Affirm", title: "Engineer" } });
const essay: AiQuestion = { id: "e", label: "Why us?", kind: "textarea", required: true, multi: false };

describe("context and prompts", () => {
  it("never carries email, phone, postal code or salary", () => {
    const sent = JSON.stringify([buildChoiceMessages(context, [choice("q1", ["Yes"])]), buildWriteMessages(context, essay)]);
    for (const secret of ["zelda.q@example.test", "555-0188", "28403", "123456"]) expect(sent).not.toContain(secret);
    expect(sent).toContain("Wilmington");
    expect(sent).toContain("Affirm");
    expect(sent).toContain("Answer null if the profile doesn't establish it");
    expect(knownFacts(answers).workAuthorization).toBe(true);
  });
});

describe("parseWriteReply", () => {
  const write = (answer: unknown, confidence = "high", extra: object = {}) => JSON.stringify({ answer, confidence, usedFacts: ["Built CI"], ...extra });

  it("accepts a grounded draft and flattens it for a one-line input", () => {
    expect(parseWriteReply(write("I built CI.\nIt was fun."), essay, context)).toEqual({ kind: "DRAFT", text: "I built CI.\nIt was fun.", confidence: "high" });
    expect(parseWriteReply(write("a\nb"), { ...essay, kind: "text" }, context)).toEqual({ kind: "DRAFT", text: "a b", confidence: "high" });
    expect(parseWriteReply(write("See https://github.com/zq."), essay, context).kind).toBe("DRAFT");
  });

  it.each([
    ["null", write(null)],
    ["empty", write("  ")],
    ["low confidence", write("Sure", "low")],
  ])("declines %s", (_n, raw) => {
    expect(parseWriteReply(raw, essay, context).kind).toBe("DECLINED");
  });

  it.each([
    ["invalid JSON", "{"],
    ["extra key", write("ok", "high", { note: 1 })],
    ["placeholder", write("I love [Company].")],
    ["foreign link", write("Visit https://evil.example/x")],
    ["email", write("Write to a@b.co")],
    ["control character", write("a\u0007b")],
  ])("rejects %s", (_n, raw) => {
    expect(parseWriteReply(raw, essay, context).kind).toBe("INVALID");
  });

  it("refuses a draft over the word limit or the box's maxlength", () => {
    expect(parseWriteReply(write("word ".repeat(151)), essay, context)).toEqual({ kind: "UNSUPPORTED", code: "TOO_LONG" });
    expect(parseWriteReply(write("123456"), { ...essay, maxLength: 5 }, context)).toEqual({ kind: "UNSUPPORTED", code: "TOO_LONG" });
  });
});

it("never asks the model which office the candidate prefers", () => {
  const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
  const q = { label: "Which Sierra office would you prefer to work from?", kind: "radio" as const, options: ["San Francisco office", "No preference"] };
  expect(aiBlockReason(q, facts)).toBe("NOT_ESTABLISHED");
});

describe("self-assessment and residency-status lists are the user's", () => {
  it("never asks whether the candidate meets the job's requirements", () => {
    for (const label of ["Do you meet all of the requirements in the position description *", "Do you possess the qualifications listed above?", "Are you qualified for this role?"]) {
      expect(aiBlockReason({ label, kind: "select", options: ["Yes", "No"] }, all)).toBe("SELF_ASSESSMENT");
      expect(isLearnableQuestion({ label, kind: "select" })).toBe(false);
    }
  });

  it("reads the options: a U.S. Person list is a legal-status question whatever its title", () => {
    const options = ["I am currently a “U.S. Person”", "I am not currently a “U.S. Person”"];
    expect(aiBlockReason({ label: "EXPORT COMPLIANCE*", kind: "select", options }, all)).toBe("LEGAL_STATUS");
    expect(aiBlockReason({ label: "Please select one", kind: "select", options }, all)).toBe("LEGAL_STATUS");
    expect(aiBlockReason({ label: "Which applies to you?", kind: "radio", options: ["Lawful permanent resident", "Other"] }, all)).toBe("LEGAL_STATUS");
    expect(aiBlockReason({ label: "Export Compliance", kind: "text" }, all)).toBe("LEGAL_STATUS");
  });
});

describe("a draft that is only too long", () => {
  it("is asked for once more, shorter, and never cut by code", () => {
    const q = { ...essay, maxLength: 40 };
    const long = JSON.stringify({ answer: "I enjoy building small and dependable tools for people who use them.", confidence: "high", usedFacts: [] });
    expect(parseWriteReply(long, q, context)).toEqual({ kind: "UNSUPPORTED", code: "TOO_LONG" });
    const [system] = withCorrection(buildWriteMessages(context, q), [{ id: "d1", code: "TOO_LONG" }]);
    expect(system?.content).toContain("too long");
  });
});
