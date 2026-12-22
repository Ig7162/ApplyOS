import { describe, expect, it } from "vitest";
import { commonAnswersSchema, type ResumeData } from "@/db/types";
import { aiBlockReason } from "./ai-answer";
import { buildCandidateAnswers } from "./candidate-answers";
import { chooseAiUsage, chooseAttestation, classifyComplianceQuestion } from "./compliance-answers";
import { mapField, normalizeLabel, type FieldKind } from "./form-field-mapping";
import { parseProfileForm } from "./profile-form";

const resume: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { country: "US" }, links: [] },
  work: [],
  education: [],
  skills: [],
  certifications: [],
  projects: [],
};
const answers = (common: Record<string, unknown> = {}) => buildCandidateAnswers(resume, {}, commonAnswersSchema.parse(common));
const ALL_NO = {
  governmentOfficial: false,
  relativeOfGovernmentOfficial: false,
  conflictOfInterest: false,
  referredBySeniorLeader: false,
  aiToolsUsage: "daily",
};
const field = (label: string, kind: FieldKind, options?: string[]) => ({ key: "#q", label, kind, required: true, ...(options ? { options } : {}) });

const AI_LABEL = "Which of the following best describes how you use AI tools today?*";
const CASES: Array<[string, string]> = [
  ["Are you a current government official or were you a government official in the last five years…", "governmentOfficial"],
  ["Are you or have you ever been a government official?", "governmentOfficial"],
  ["Are you a close relative of a government official (i.e., child/step-child, spouse/partner, …)", "relativeOfGovernmentOfficial"],
  ["Do you have any relatives who are government officials?", "relativeOfGovernmentOfficial"],
  ["Are you or any of your close relatives a government official?", "anyGovernmentTie"],
  ["To your knowledge, do you or a close relative currently hold a role, have a significant financial interest …", "conflictOfInterest"],
  ["Do you have a conflict of interest?", "conflictOfInterest"],
  ["To your knowledge, were you referred to this position by a senior leader or decision\u2011maker…", "referredBySeniorLeader"],
  [AI_LABEL, "aiToolsUsage"],
  ["How often do you use AI tools?", "aiToolsUsage"],
];

describe("compliance questions", () => {
  it.each(CASES)("recognizes %s", (label, topic) => {
    expect(classifyComplianceQuestion(normalizeLabel(label))).toBe(topic);
  });

  it.each(CASES)("never sends %s to the model", (label) => {
    const facts = { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true };
    for (const kind of ["combobox", "textarea", "yesno"] as const) expect(aiBlockReason({ label, kind }, facts)).not.toBeNull();
  });

  it.each(CASES)("hands %s to the human while unset", (label) => {
    expect(mapField(field(label, "combobox"), answers())).toMatchObject({ kind: "NEEDS_HUMAN" });
  });

  it.each(CASES.filter(([, t]) => t !== "aiToolsUsage"))("answers %s from the saved value", (label) => {
    expect(mapField(field(label, "combobox"), answers(ALL_NO))).toEqual({ kind: "VALUE", value: "No", choose: "attestation" });
    expect(mapField(field(label, "radio", ["Yes", "No"]), answers(ALL_NO))).toEqual({ kind: "VALUE", value: "No" });
  });

  it("answers a you-or-relative question only when both are known or one is yes", () => {
    const label = "Are you or any of your close relatives a government official?";
    expect(mapField(field(label, "select", ["Yes", "No"]), answers({ governmentOfficial: false }))).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(field(label, "select", ["Yes", "No"]), answers({ governmentOfficial: true }))).toEqual({ kind: "VALUE", value: "Yes" });
  });

  it("leaves reversed wording, essays and consent about AI to the human", () => {
    for (const [label, kind] of [
      ["Please confirm you are not a government official", "combobox"],
      ["Do you have a conflict of interest?", "textarea"],
      [AI_LABEL, "text"],
      ["I understand that Coinbase may use AI tools to assist in the application and interview process", "combobox"],
    ] as const) {
      expect(mapField(field(label, kind), answers(ALL_NO))).toMatchObject({ kind: "NEEDS_HUMAN" });
    }
  });

  it("picks sentence options by polarity, or nothing when unclear", () => {
    const options = ["Yes, I am a government official", "No, I am not a government official", "Prefer not to say"];
    expect(chooseAttestation(options, true)).toBe(0);
    expect(chooseAttestation(options, false)).toBe(1);
    expect(chooseAttestation(["I am a government official", "I am not a government official"], false)).toBe(1);
    expect(chooseAttestation(["Yes, currently", "Yes, previously", "No"], true)).toBeNull();
  });

  it("maps the saved AI-tool level to the closest option", () => {
    const options = [
      "I don't use AI tools",
      "I occasionally experiment with them",
      "I use them several times a week",
      "They are a core part of my daily work",
    ];
    ["none", "occasionally", "regularly", "daily"].forEach((level, i) => expect(chooseAiUsage(options, level)).toBe(i));
    expect(mapField(field(AI_LABEL, "select", options), answers(ALL_NO))).toEqual({ kind: "VALUE", value: options[3] });
    expect(chooseAiUsage(["Basic", "Advanced"], "daily")).toBeNull();
    expect(chooseAiUsage(["Daily for code", "Daily for writing"], "daily")).toBeNull();
    expect(chooseAiUsage(["Sometimes, not daily", "Never"], "daily")).toBeNull();
  });

  it("parses the profile selects, defaulting to not set", () => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ fullName: "Z Q", email: "z@example.test", country: "US", governmentOfficial: "no", aiToolsUsage: "daily" })) fd.set(k, v);
    const parsed = parseProfileForm(fd);
    expect(parsed.ok && parsed.value.commonAnswers).toMatchObject({ governmentOfficial: false, conflictOfInterest: null, aiToolsUsage: "daily" });
    fd.set("aiToolsUsage", "constantly");
    expect(parseProfileForm(fd).ok).toBe(false);
  });
});

describe("AI usage on Coinbase's real options", () => {
  const coinbase = [
    "I am opposed to using AI tools in my workflow and prefer traditional/manual workflows.",
    "I do not use AI tools for my work but I am not against it.",
    "I have experimented with AI tools (professionally and/or personally).",
    "I regularly use AI tools to speed up existing tasks (e.g., drafting, summarizing, debugging, basic analysis).",
    "I design or automate workflows with AI tools (e.g., building agents, integrating AI into team processes).",
  ];
  it.each([
    ["none", 1],
    ["occasionally", 2],
    ["regularly", 3],
    ["daily", 3],
    ["builds", 4],
  ] as const)("%s → option %i", (level, idx) => {
    expect(chooseAiUsage(coinbase, level)).toBe(idx);
  });
});
