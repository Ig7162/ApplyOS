import { describe, expect, it } from "vitest";
import { reportEntry, type FillReportEntry } from "./fill-report";
import { acceptScreening, buildScreeningMessages, knockouts, screeningAnswers, screeningResume, fitsTailoredResume, type ScreeningInputs } from "./screening-panel";

const entry = (label: string, value: string, extra: Partial<Parameters<typeof reportEntry>[0]> = {}): FillReportEntry =>
  reportEntry({ label, value, kind: "text", outcome: "FILLED", source: "profile", required: true, ...extra });

const inputs: ScreeningInputs = {
  company: "Acme",
  role: "Software Engineer",
  posting: "Requirements: TypeScript and Kubernetes. 3+ years of experience. We will not sponsor visas.",
  resume: screeningResume({
    name: "Pat Doe",
    education: ["BS Computer Science, UNCW"],
    experience: [{ title: "Intern", company: "Initech", dates: "2026", bullets: ["Built 40 Playwright tests in TypeScript, pat@example.com"] }],
    projects: [],
    skills: [{ name: "Languages", keywords: ["TypeScript"] }],
  }),
  answers: [{ label: "Will you now or in the future require sponsorship?", value: "Yes", required: true }],
  profileText: "TypeScript Playwright Docker",
};

describe("screening inputs", () => {
  it("leaves out EEO, contact details, passwords, files and masked values", () => {
    const answers = screeningAnswers([
      entry("Gender", "Female", { source: "eeo" }),
      entry("Are you a veteran?", "No", { source: "saved_answer" }),
      entry("Race", "Asian"),
      entry("Email", "pat@example.com", { kind: "email" }),
      entry("Phone", "910-555-0100", { kind: "tel" }),
      entry("Home address", "12 Oak Street"),
      entry("Where do you live?", "12 Oak Street, Wilmington"),
      entry("Password", "hunter2", { kind: "password" }),
      entry("Resume", "resume.pdf", { kind: "file" }),
      entry("Desired salary", "100000"),
      entry("LinkedIn", "https://linkedin.com/in/pat"),
      entry("How can we reach you?", "Text 910-555-0100"),
      entry("Why us?", "I like payments. Mail pat@example.com", { outcome: "AI_DRAFT", source: "ai" }),
      entry("Are you authorized to work in the US?", "Yes"),
    ]);
    expect(answers.map((a) => a.label)).toEqual(["How can we reach you?", "Why us?", "Are you authorized to work in the US?"]);
    const sent = JSON.stringify(buildScreeningMessages({ ...inputs, answers }, []));
    for (const secret of ["pat@example.com", "Pat Doe", "555", "Oak Street", "hunter2", "Female", "veteran"]) expect(sent).not.toContain(secret);
  });
});

describe("screening reply", () => {
  const reply = (reasons: string[], suggestions: string[]) =>
    acceptScreening(JSON.stringify({ personas: [{ persona: "ats", verdict: "MAYBE", reasons, suggestions }] }), inputs)![0]!;

  it("drops claims about numbers and technologies the inputs do not hold", () => {
    const r = reply(["Led a team of 12 engineers", "Strong Rust background", "Kubernetes experience is solid"], []);
    expect(r.reasons).toEqual([]);
  });

  it("keeps gaps and supported points, never 'add X'", () => {
    const r = reply(["Gap: no Kubernetes shown", "The posting asks for Kubernetes", "40 Playwright tests are concrete"], []);
    expect(r.reasons).toHaveLength(3);
    expect(reply([], ["Add Kubernetes to your skills", "Not shown: add Kubernetes"]).suggestions).toEqual([]);
    expect(reply([], ["Gap: no Kubernetes in your resume", "Lead with the Playwright bullet"]).suggestions).toHaveLength(2);
    expect(reply([], ["Surface your Docker work"]).suggestions).toHaveLength(1);
  });

  it("caps counts and lengths and refuses unreadable replies", () => {
    const r = reply(["a ".repeat(400), "b", "c", "d"], ["x", "y", "z"]);
    expect(r.reasons).toHaveLength(3);
    expect(r.reasons[0]!.length).toBeLessThanOrEqual(240);
    expect(r.suggestions).toHaveLength(2);
    expect(acceptScreening("nope", inputs)).toBeNull();
    expect(acceptScreening(JSON.stringify({ personas: [{ persona: "ceo", verdict: "PASS" }] }), inputs)).toBeNull();
  });

  it("offers Apply it only where the tailored resume can act", () => {
    expect(fitsTailoredResume("Lead with the Playwright bullet")).toBe(true);
    expect(fitsTailoredResume("Gap: no Kubernetes in your resume")).toBe(false);
  });
});

describe("knockouts", () => {
  const base = { posting: inputs.posting, needsSponsorship: false, experienceMonths: 48 };
  it("flags a sponsorship answer against a refusal, and short experience", () => {
    expect(knockouts({ ...base, answers: inputs.answers })).toEqual([expect.stringContaining("sponsor")]);
    expect(knockouts({ ...base, answers: [], experienceMonths: 6 })).toEqual([expect.stringContaining("3+ years")]);
  });
  it("flags nothing without a posting or a conflict", () => {
    expect(knockouts({ ...base, answers: [] })).toEqual([]);
    expect(knockouts({ ...base, posting: "", answers: inputs.answers })).toEqual([]);
  });
});
