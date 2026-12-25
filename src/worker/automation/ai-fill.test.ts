import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createAiRuntime, type AiSession } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch, type SentRequest } from "../ai/test-fakes";
import { optionalForAi, runAiStep } from "./ai-step";
import { createAshbyFiller } from "./ashby-filler";
import { createFakeAshbyPage, essay, radioField, resumeField, textField, yesNoField } from "./fake-ashby-page";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createFakeLeverPage, type LeverFieldSpec } from "./fake-lever-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import { createLeverFiller } from "./lever-filler";
import type { FillerContext, FormFiller, PageLike, StepResult } from "./types";

type Human = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

const resumeData: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Acme Widgets", title: "Intern", startDate: "2026-06", endDate: null, highlights: ["Built CI"] }],
  education: [],
  skills: [],
  certifications: [],
  projects: [],
};
const answers = buildCandidateAnswers(resumeData, { workAuthorization: "US citizen", requiresSponsorship: false, earliestStartDate: "2027-01-11" });
const eeo = { gender: "Nonbinary-sentinel", raceEthnicity: ["Sentinel-race"], veteranStatus: "sentinel-vet", disabilityStatus: "sentinel-dis", hispanicLatino: false as const };
const DRAFT = "I built CI at Acme Widgets and want to keep doing it.";
const PRIVATE = ["zelda.q@example.test", "910-555-0188", "sentinel", "Sentinel"];
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 80, optionWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0 };

/** Plays the model: every choice question gets `pick`, every essay gets DRAFT. */
function model(pick: string) {
  return (req: SentRequest) => {
    const data = JSON.parse(req.body.messages[1]?.content.replace(/^DATA:\n/, "") ?? "{}") as { questions?: Array<{ id: string; options: string[] }> };
    if (!data.questions) return completion(JSON.stringify({ answer: DRAFT, confidence: "high", usedFacts: ["Built CI"] }));
    return completion(
      JSON.stringify({ answers: data.questions.map((q) => ({ id: q.id, answer: q.options.includes(pick) ? pick : null, confidence: "high", reason: "profile" })) }),
    );
  };
}

function makeAi(handler: Parameters<typeof fakeFetch>[0]): { ai: AiSession; sent: SentRequest[] } {
  const f = fakeFetch(handler);
  const runtime = createAiRuntime(aiEnv(), { fetch: f.fetch, redis: fakeCounters(), clock: fakeClock() });
  if (!runtime) throw new Error("no runtime");
  return { ai: runtime.createSession("u1", buildAiContext({ resume: resumeData, answers, job: { company: "Acme", title: "Engineer" } }), knownFacts(answers)), sent: f.sent };
}

async function run(filler: FormFiller, page: PageLike, jobUrl: string, ai: AiSession | undefined) {
  const events: string[] = [];
  const ctx: FillerContext = {
    page, jobUrl, signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume: { name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") } },
    eeo,
    log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
    ...(ai ? { ai } : {}),
  };
  const handoffs: Human[] = [];
  for await (const step of filler.run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    handoffs.push(step);
    if (step.reason === "FINAL_REVIEW") break;
  }
  return { events, handoffs, logged: events.join("\n") };
}

function expectPrivate(sent: SentRequest[], logged: string) {
  const bodies = JSON.stringify(sent.map((r) => r.body));
  for (const s of PRIVATE) expect(bodies).not.toContain(s);
  expect(logged).not.toContain(DRAFT);
  expect(logged).not.toContain("You help fill in a job application");
  for (const s of PRIVATE) expect(logged).not.toContain(s);
}

const CONSENT = "Applicant Arbitration Agreement Acknowledgement";
const WHY = "Why do you want to work at Acme?";

const greenhouse = (): FakeFieldSpec[] => [
  { selector: "#first_name", label: "First Name *", kind: "text", required: true },
  { selector: "#essay", label: WHY, kind: "textarea", required: true },
  { selector: "#tool", label: "Do you enjoy testing?", kind: "select", required: true, options: ["Yes", "No"] },
  { selector: "#shift", label: "Which schedule suits you?", kind: "combobox", required: true, allOptions: ["Days", "Nights"] },
  { selector: "#arb", label: CONSENT, kind: "combobox", required: true, menu: ["Yes", "No"] },
  { selector: "#box", label: "I certify the above", kind: "checkbox", required: true },
];
const GH_URL = "https://job-boards.greenhouse.io/acme/jobs/1";

describe("Greenhouse with the AI step", () => {
  it("drafts the essay, answers choices, leaves consents alone and names what it wrote", async () => {
    const fake = createFakeGreenhousePage(greenhouse());
    const { ai, sent } = makeAi((r) => {
      const data = r.body.messages[1]?.content ?? "";
      if (r.body.messages[0]?.content.startsWith("You classify")) return completion(JSON.stringify({ answers: [] }));
      return data.includes('"questions"') ? model(data.includes("Days") ? "Days" : "Yes")(r) : model("")(r);
    });
    const r = await run(createGreenhouseFiller(fast), fake.page, GH_URL, ai);

    expect(fake.values.get("#essay")).toBe(DRAFT);
    expect(fake.actions.some((a) => a.type === "click" && a.detail === "Days")).toBe(true);
    expect(fake.actions.some((a) => a.selector === "#box")).toBe(false);
    expect(fake.actions.some((a) => a.selector === "#arb")).toBe(false);
    expect(fake.checked.size).toBe(0);
    expect(r.handoffs.map((h) => h.reason)).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(r.handoffs.at(-1)?.detail).toContain("AI drafted");
    expect(r.handoffs.at(-1)?.detail).toContain(WHY);
    // One classifier call for the unfamiliar wordings, one for the choices.
    const groq = sent.filter((s) => s.url.includes("groq"));
    expect(groq.map((s) => s.body.messages[0]?.content.startsWith("You classify"))).toEqual([true, false]);
    expect(sent.filter((s) => s.url.includes("googleapis"))).toHaveLength(1);
    expect(JSON.stringify(sent.map((s) => s.body))).not.toContain("Arbitration");
    expect(r.logged).toContain('"outcome":"AI_DRAFT"');
    expect(r.logged).toContain('"outcome":"AI_BLOCKED"');
    expect(r.logged).toContain('"event":"ai.summary"');
    expectPrivate(sent, r.logged);
  });

  it("hands off when the providers fail, without crashing the run", async () => {
    const fake = createFakeGreenhousePage(greenhouse());
    const { ai } = makeAi(() => new Response("{}", { status: 401 }));
    const r = await run(createGreenhouseFiller(fast), fake.page, GH_URL, ai);
    expect(r.handoffs.map((h) => h.reason)).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(r.handoffs.at(-1)?.detail).toBeUndefined();
    expect(r.logged).toContain('"outcome":"AI_ERROR"');
  });

  it("without a provider nothing AI-related happens", async () => {
    const fake = createFakeGreenhousePage(greenhouse());
    const r = await run(createGreenhouseFiller(fast), fake.page, GH_URL, undefined);
    expect(fake.values.get("#essay")).toBe("");
    expect(fake.actions.some((a) => a.selector === "#shift")).toBe(false);
    expect(r.logged).not.toContain('"event":"ai.');
  });
});

describe("Lever with the AI step", () => {
  const specs = (): LeverFieldSpec[] => [
    { selector: 'input[name="name"]', name: "name", label: "Full name✱", kind: "text", required: true },
    { selector: 'textarea[name="cards[a][field0]"]', name: "cards[a][field0]", label: WHY, kind: "textarea", required: true },
    { selector: 'select[name="cards[a][field1]"]', name: "cards[a][field1]", label: "Do you enjoy testing?", kind: "select", required: true, options: ["Yes", "No"] },
    { selector: 'input[name="consent"]', name: "consent", label: "I agree to the privacy policy", kind: "checkbox", required: true },
    { selector: 'select[name="eeo[gender]"]', name: "eeo[gender]", label: "Gender", kind: "select", required: true, options: ["Male", "Female"] },
  ];

  it("drafts, answers, and leaves consent and self-ID alone", async () => {
    const fake = createFakeLeverPage(specs());
    const { ai, sent } = makeAi(model("Yes"));
    const r = await run(createLeverFiller(fast), fake.page, "https://jobs.lever.co/acme/1", ai);
    expect(fake.values.get('textarea[name="cards[a][field0]"]')).toBe(DRAFT);
    expect(fake.values.get('select[name="cards[a][field1]"]')).toBe("Yes");
    expect(fake.checked.size).toBe(0);
    expect(r.handoffs.at(-1)?.detail).toContain("AI drafted 2 answers");
    expectPrivate(sent, r.logged);
  });
});

describe("Ashby with the AI step", () => {
  it("drafts, answers yes/no and radios, fills the start date by rule and skips the consent", async () => {
    const fake = createFakeAshbyPage([
      resumeField(),
      essay(WHY, true),
      yesNoField("Do you enjoy testing?"),
      radioField("Which schedule suits you?", ["Days", "Nights"]),
      textField("When can you start a new role?", true, { placeholder: "Pick date..." }),
      yesNoField(CONSENT),
    ]);
    const { ai, sent } = makeAi((r) => {
      const data = r.body.messages[1]?.content ?? "";
      if (!data.includes('"questions"')) return model("")(r);
      const qs = (JSON.parse(data.replace(/^DATA:\n/, "")) as { questions: Array<{ id: string; options: string[] }> }).questions;
      return completion(JSON.stringify({ answers: qs.map((q) => ({ id: q.id, answer: q.options[0], confidence: "medium", reason: "r" })) }));
    });
    const r = await run(createAshbyFiller(fast), fake.page, "https://jobs.ashbyhq.com/acme/1", ai);

    expect(fake.question(WHY).querySelector("textarea")?.value).toBe(DRAFT);
    expect(fake.question("Do you enjoy testing?").querySelector('button[data-option="yes"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(fake.question("Which schedule suits you?").querySelector("input")?.checked).toBe(true);
    expect(fake.question("When can you start").querySelector("input")?.value).toBe("01/11/2027");
    expect(fake.question(CONSENT).querySelectorAll('button[aria-pressed="true"]')).toHaveLength(0);
    expect(r.handoffs.map((h) => h.reason)).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expectPrivate(sent, r.logged);
  });
});

describe("fill and flag", () => {
  it("flags a medium answer to check, not a high one", async () => {
    const written: Record<string, string[]> = {};
    const { ai } = makeAi((r) => {
      const qs = (JSON.parse(r.body.messages[1]!.content.replace(/^DATA:\n/, "")) as { questions: Array<{ id: string; options: string[] }> }).questions;
      return completion(JSON.stringify({ answers: qs.map((q, i) => ({ id: q.id, answer: q.options[0], confidence: i === 0 ? "medium" : "high", reason: "r" })) }));
    });
    const flags: Array<[string, string | undefined]> = [];
    const result = await runAiStep(
      ai,
      ["Which team suits you?", "Which schedule suits you?"].map((label) => ({
        question: { id: label, label, kind: "radio" as const, required: false, multi: false, options: ["One", "Two"] },
        apply: async (answer: string[]) => void (written[label] = answer),
      })),
      { signal: new AbortController().signal, log: () => undefined, filled: async (ids) => new Set(ids), report: (e) => void flags.push([e.label, e.flag]) },
    );
    expect(flags).toEqual([["Which team suits you?", "check"], ["Which schedule suits you?", undefined]]);
    expect([...result.written.keys()]).toEqual(Object.keys(written));
  });

  it("offers an optional field only when it is safe to leave a mistake in it", () => {
    const optional = (label: string, outcome = "SKIPPED", required = false) => optionalForAi({ label, required }, outcome);
    expect(optional("Favorite color")).toBe(true);
    expect(optional("Favorite color", "FILLED")).toBe(false);
    expect(optional("Favorite color", "SKIPPED", true)).toBe(false);
    expect(optional("Anything else you would like to share?")).toBe(false);
  });
});
