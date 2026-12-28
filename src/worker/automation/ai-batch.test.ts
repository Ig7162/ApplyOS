import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildAiContext, chunkByBudget, knownFacts, parseDraftBatch, type AiQuestion } from "@/domain/ai-answer";
import { estimateTokens } from "@/domain/ai-pacing";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createAiRuntime, type AiEnv } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch, type SentRequest } from "../ai/test-fakes";
import { MAX_BATCH_CHOICES, runAiStep, type AiCandidate } from "./ai-step";

const resume: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Acme Widgets", title: "Intern", startDate: "2026-06", endDate: null, highlights: ["Built CI"] }],
  education: [],
  skills: [],
  certifications: [],
  projects: [],
};
const answers = buildCandidateAnswers(resume, {});
const context = buildAiContext({ resume, answers, job: { company: "Acme", title: "Engineer" } });
const DRAFT = "I built CI at Acme Widgets.";

type Asked = Array<{ id: string; label: string; options?: string[] }>;
const dataOf = (r: SentRequest) => JSON.parse(r.body.messages[1]?.content.replace(/^DATA:\n/, "") ?? "{}") as { questions?: Asked; question?: { label: string } };
const choiceItem = (id: string, answer: unknown, confidence = "high") => ({ id, answer, confidence, reason: "r" });
const draftItem = (id: string, answer: unknown) => ({ id, answer, confidence: "high", usedFacts: ["Built CI"] });
/** A well-behaved model: "Yes" to every choice, DRAFT to every essay. */
const good = (r: SentRequest): Response => {
  const { questions } = dataOf(r);
  if (!questions) return completion(JSON.stringify({ answer: DRAFT, confidence: "high", usedFacts: [] }));
  return completion(JSON.stringify({ answers: questions.map((q) => (q.options ? choiceItem(q.id, "Yes") : draftItem(q.id, DRAFT))) }));
};

function field(id: string, over: Partial<AiQuestion> = {}) {
  const written: string[][] = [];
  const question: AiQuestion = { id, label: `Do you enjoy ${id}?`, kind: "select", required: true, multi: false, options: ["Yes", "No"], ...over };
  const candidate: AiCandidate = { question, apply: async (a) => void written.push(a) };
  return { candidate, written };
}
const essay = (id: string) => field(id, { kind: "textarea", label: `Why ${id}?`, options: undefined });

async function run(fields: AiCandidate[], handler: (r: SentRequest, n: number) => Response = good, env: Partial<AiEnv> = {}) {
  const f = fakeFetch(handler);
  const runtime = createAiRuntime(aiEnv(env), { fetch: f.fetch, redis: fakeCounters(), clock: fakeClock() });
  if (!runtime) throw new Error("no runtime");
  const ai = runtime.createSession("u1", context, knownFacts(answers));
  const events: Array<Record<string, unknown>> = [];
  const reports: FillReportEntry[] = [];
  const result = await runAiStep(ai, fields, {
    signal: new AbortController().signal,
    log: (event, data) => void events.push({ event, ...data }),
    filled: async (ids) => new Set(ids),
    report: (e) => void reports.push(e),
  });
  const of = (event: string) => events.filter((e) => e.event === event);
  return { result, sent: f.sent, events, reports, batches: of("ai.batch"), fields: of("ai.field"), calls: ai.usage().calls };
}

describe("one call per form", () => {
  it("sends every choice in one FAST prompt and every essay in one WRITE prompt", async () => {
    const choices = [field("a"), field("b"), field("c")];
    const essays = [essay("x"), essay("y")];
    const r = await run([...choices, ...essays].map((f) => f.candidate));
    expect(r.sent).toHaveLength(2);
    expect(r.calls).toBe(2);
    expect(dataOf(r.sent[0]!).questions?.map((q) => q.id)).toEqual(["q1", "q2", "q3"]);
    expect(dataOf(r.sent[1]!).questions?.map((q) => q.label)).toEqual(["Why x?", "Why y?"]);
    expect([...r.result.answered]).toEqual(["a", "b", "c", "x", "y"]);
    expect(r.batches).toEqual([
      { event: "ai.batch", fields: 3, chunks: 1, provider: "groq", outcome: "OK" },
      { event: "ai.batch", fields: 2, chunks: 1, provider: "gemini", outcome: "OK" },
    ]);
    expect(r.reports.map((e) => e.confidence)).toEqual(["high", "high", "high", undefined, undefined]);
    const logged = JSON.stringify(r.events);
    expect(logged).not.toContain(DRAFT);
    for (const secret of ["zelda.q@example.test", "555-0188"]) expect(JSON.stringify(r.sent.map((s) => s.body))).not.toContain(secret);
  });

  it("keeps blocked fields out of the batch", async () => {
    const consent = field("arb", { label: "Applicant Arbitration Agreement Acknowledgement" });
    const pay = essay("pay");
    pay.candidate.question.label = "What are your salary expectations?";
    const r = await run([field("a").candidate, consent.candidate, essay("x").candidate, pay.candidate]);
    const bodies = JSON.stringify(r.sent.map((s) => s.body));
    expect(bodies).not.toContain("Arbitration");
    expect(bodies).not.toContain("salary expectations");
    expect([...consent.written, ...pay.written]).toEqual([]);
    expect(r.fields.filter((e) => e.outcome === "AI_BLOCKED")).toHaveLength(2);
  });

  it("asks once more for an unusable draft, then leaves it to the human, and applies the valid ones", async () => {
    const ok = field("a");
    const mismatch = field("b");
    const low = field("c");
    const missing = field("d");
    const goodEssay = essay("x");
    const badEssay = essay("y");
    const r = await run([ok, mismatch, low, missing, goodEssay, badEssay].map((f) => f.candidate), (req) => {
      const qs = dataOf(req).questions ?? [];
      const items = qs[0]?.options
        ? [choiceItem("q1", "Yes"), choiceItem("q2", "yes"), choiceItem("q3", "Yes", "low")]
        : [draftItem("d1", DRAFT), draftItem("d2", "I love [Company].")];
      return completion(JSON.stringify({ answers: items }));
    });
    expect([...r.result.answered]).toEqual(["a", "x"]);
    expect([mismatch.written, low.written, missing.written, badEssay.written]).toEqual([[], [], [], []]);
    expect(r.fields.filter((e) => e.outcome === "AI_DECLINED")).toHaveLength(3);
    expect(r.fields.find((e) => e.label === "Why y?")).toMatchObject({ outcome: "AI_BLOCKED", code: "UNUSABLE_DRAFT" });
    expect(r.calls).toBe(3);
  });

  it("leaves a pick the resume does not back, with a code", async () => {
    const claim = field("a", { label: "Do you have experience with Kubernetes?" });
    const r = await run([claim.candidate], () => completion(JSON.stringify({ answers: [choiceItem("q1", "Yes")] })));
    expect(claim.written).toEqual([]);
    expect(r.fields[0]).toMatchObject({ outcome: "AI_BLOCKED", code: "UNSUPPORTED_ANSWER" });
  });

  it("writes what is left of a draft refused twice, marked for the user to check", async () => {
    const box = essay("x");
    const kept = "I enjoy building tools that people use every day and I care about clear, careful work. I like small teams that ship often and talk to the people they build for.";
    const r = await run([box.candidate], () => completion(JSON.stringify({ answer: `${kept} I am also an expert in Kubernetes.`, confidence: "high", usedFacts: [] })));
    expect(r.calls).toBe(2);
    expect(box.written).toEqual([[kept]]);
    expect(r.reports[0]).toMatchObject({ outcome: "AI_DRAFT", flag: "check" });
  });

  it("splits by count, one call per chunk", async () => {
    const many = Array.from({ length: MAX_BATCH_CHOICES + 5 }, (_, i) => field(`f${i}`));
    const r = await run(many.map((f) => f.candidate));
    expect(r.calls).toBe(2);
    expect(r.sent.map((s) => dataOf(s).questions?.length)).toEqual([MAX_BATCH_CHOICES, 5]);
    expect(r.result.answered.size).toBe(many.length);
    expect(r.batches[0]).toMatchObject({ fields: 25, chunks: 2, outcome: "OK" });
  });

  it("splits by the Groq token budget", async () => {
    const options = ["Yes", ...Array.from({ length: 30 }, (_, i) => `A fairly long option text number ${i}`)];
    const many = Array.from({ length: 8 }, (_, i) => field(`f${i}`, { options }));
    const r = await run(many.map((f) => f.candidate), good, { GROQ_TPM: 3000 });
    expect(r.sent.length).toBeGreaterThan(1);
    expect(r.sent.length).toBeLessThan(8);
    for (const s of r.sent) {
      const chars = s.body.messages.reduce((n, m) => n + m.content.length, 0);
      expect(estimateTokens(chars, s.body.max_completion_tokens as number)).toBeLessThanOrEqual(3000);
    }
    expect(r.result.answered.size).toBe(8);
  });

  it("falls back to one call per field when a whole batch fails", async () => {
    const r = await run([field("a"), field("b")].map((f) => f.candidate), (req, n) => (n === 1 ? completion("not json") : good(req)));
    expect(r.sent.map((s) => dataOf(s).questions?.length)).toEqual([2, 1, 1]);
    expect([...r.result.answered]).toEqual(["a", "b"]);
    expect(r.batches[0]).toMatchObject({ chunks: 1, outcome: "FALLBACK" });
    expect(r.fields).toHaveLength(2);
  });

  it("leaves the rest to the human when the calls run out during the fallback", async () => {
    const fields = [field("a"), field("b"), field("c")];
    const r = await run(fields.map((f) => f.candidate), (req, n) => (n === 1 ? completion("not json") : good(req)), { AI_MAX_CALLS_PER_RUN: 2 });
    expect(r.sent).toHaveLength(2);
    expect([...r.result.answered]).toEqual(["a"]);
    expect(r.fields.filter((e) => e.code === "CAP")).toHaveLength(2);
  });
});

describe("chunkByBudget", () => {
  const cost = (c: number[]) => 100 + c.reduce((a, b) => a + b, 0);
  it("packs greedily, sends an oversized item alone, and ignores a budget nothing fits", () => {
    expect(chunkByBudget([10, 10, 10], { maxItems: 20, budget: 120, cost })).toEqual([[10, 10], [10]]);
    expect(chunkByBudget([10, 500, 10], { maxItems: 20, budget: 200, cost })).toEqual([[10], [500], [10]]);
    expect(chunkByBudget([10, 10, 10], { maxItems: 2, budget: 50, cost })).toEqual([[10, 10], [10]]);
    expect(chunkByBudget([], { maxItems: 2, cost })).toEqual([]);
  });
});

describe("parseDraftBatch", () => {
  const q = (id: string, maxLength?: number): AiQuestion => ({ id, label: "Why?", kind: "textarea", required: true, multi: false, ...(maxLength ? { maxLength } : {}) });
  it("judges each draft on its own", () => {
    const got = parseDraftBatch(JSON.stringify({ answers: [draftItem("d1", DRAFT), draftItem("d2", DRAFT), draftItem("d3", DRAFT), draftItem("d3", DRAFT)] }), [q("d1"), q("d2", 5), q("d3"), q("d4")], context);
    expect([...(got ?? [])].map(([, v]) => v.kind)).toEqual(["DRAFT", "INVALID", "INVALID", "DECLINED"]);
    expect(parseDraftBatch("nope", [q("d1")], context)).toBeNull();
  });
});

describe("one retry for a draft the honesty checks refused", () => {
  const BUILT = "Tell us about an application you built yourself. What was the problem you were solving, how did you build it, how did you measure success of the application?*";
  const OWNED = "This role doesn't require professional experience -- Tell us about a time you took ownership";
  const NUMBERED = "I built CI at Acme Widgets and cut build time by 40%.";
  const essays = () => [field("x", { kind: "textarea", label: BUILT, options: undefined }), field("y", { kind: "textarea", label: OWNED, options: undefined })];
  const reply = (r: SentRequest, answer: string) => {
    const { questions } = dataOf(r);
    return completion(JSON.stringify(questions ? { answers: questions.map((q) => draftItem(q.id, answer)) } : { answer, confidence: "high", usedFacts: [] }));
  };

  it("asks once, in one call, saying what was wrong", async () => {
    const [a, b] = essays();
    const r = await run([a!.candidate, b!.candidate], (req, n) => reply(req, n === 1 ? NUMBERED : DRAFT));
    expect(r.sent).toHaveLength(2);
    expect(r.calls).toBe(2);
    const system = r.sent[1]!.body.messages[0]!.content;
    expect(system).toContain("question d1 was rejected");
    expect(system).toContain("question d2 was rejected");
    expect(system).toContain("no numbers at all");
    expect([a!.written, b!.written]).toEqual([[[DRAFT]], [[DRAFT]]]);
    expect(r.fields.some((e) => e.outcome === "AI_BLOCKED")).toBe(false);
  });

  it("applies the same checks and leaves a still-unsupported draft to the user", async () => {
    const [a] = essays();
    const r = await run([a!.candidate], (req) => reply(req, NUMBERED));
    expect(r.sent).toHaveLength(2);
    expect(a!.written).toEqual([]);
    expect(r.fields).toEqual([expect.objectContaining({ outcome: "AI_BLOCKED", code: "UNSUPPORTED_NUMBER" })]);
  });
});
