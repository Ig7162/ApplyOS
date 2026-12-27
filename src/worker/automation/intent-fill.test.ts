import { describe, expect, it } from "vitest";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createAiRuntime } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch, type SentRequest } from "../ai/test-fakes";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import type { FailedField, FillerContext } from "./types";

const resume = { schemaVersion: 1 as const, basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] };
const answers = { ...buildCandidateAnswers(resume, {}), willingToRelocate: true, referralSource: "University career fair" };

const specs = (): FakeFieldSpec[] => [
  { selector: "#first_name", label: "First Name *", kind: "text", required: true },
  { selector: "#move", label: "Would a move to Austin suit you? *", kind: "select", required: true, options: ["I am up for it", "I am not up for it"] },
  { selector: "#heard", label: "How did you hear about us? *", kind: "select", required: true, options: ["Campus recruiting event", "Friend"] },
  { selector: "#team", label: "Which team would you like? *", kind: "select", required: true, options: ["Platform", "Growth"] },
];
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10, stuckGraceMs: 20 };

/** Names the intent of the move question and matches the referral option; nothing else. */
const model = (req: SentRequest): Response => {
  const data = JSON.parse(req.body.messages[1]?.content.replace(/^DATA:\n/, "") ?? "{}") as {
    questions?: Array<{ id: string; label: string; intent?: string }>;
    items?: Array<{ id: string }>;
  };
  if (req.body.messages[0]?.content.startsWith("You classify")) {
    return completion(JSON.stringify({ answers: (data.questions ?? []).map((q) => ({ id: q.id, intent: q.label.includes("move") ? "RELOCATION" : "NONE", confidence: "high" })) }));
  }
  if (data.items) return completion(JSON.stringify({ answers: data.items.map((i) => ({ id: i.id, option: "Campus recruiting event", confidence: "high" })) }));
  return completion(JSON.stringify({ answers: [] }));
};

async function run(store: Map<string, string>) {
  const f = fakeFetch(model);
  const counters = fakeCounters();
  const redis = { ...counters, get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: string) => void store.set(k, v) };
  const runtime = createAiRuntime(aiEnv(), { fetch: f.fetch, redis, clock: fakeClock() });
  if (!runtime) throw new Error("no runtime");
  const fake = createFakeGreenhousePage(specs());
  const entries: FillReportEntry[] = [];
  const events: Array<Record<string, unknown>> = [];
  const failed: FailedField[] = [];
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume: null },
    ai: runtime.createSession("u1", buildAiContext({ resume, answers, job: { company: "Acme", title: "Engineer" } }), knownFacts(answers)),
    report: (e) => void entries.push(e),
    log: (event, data) => void events.push({ event, ...data }),
    snapshot: async (x) => void failed.push(x),
  };
  for await (const step of createGreenhouseFiller(fast).run(ctx)) if (step.kind === "NEEDS_HUMAN" && step.reason === "FINAL_REVIEW") break;
  const entry = (start: string) => entries.find((e) => e.label.startsWith(start));
  return { fake, entry, events, sent: f.sent, failed };
}

describe("unseen wordings and near-miss options", () => {
  it("fills them through the rules, sending only labels, options and the one saved answer", async () => {
    const store = new Map<string, string>();
    const r = await run(store);
    expect(r.fake.values.get("#move")).toBe("I am up for it");
    expect(r.fake.values.get("#heard")).toBe("Campus recruiting event");
    expect(r.entry("Would a move")).toMatchObject({ outcome: "FILLED", intent: true });
    expect(r.entry("How did you hear")).toMatchObject({ outcome: "FILLED", matched: "equivalence" });
    expect(r.entry("Which team")?.outcome).toBe("NEEDS_YOU");
    expect(r.failed.map((x) => [x.selector, x.outcome])).toContainEqual(["#team", "NEEDS_HUMAN_MAPPER"]);

    const classify = r.sent.find((s) => s.body.messages[0]?.content.startsWith("You classify"))!;
    const body = JSON.stringify(classify.body);
    for (const private_ of ["Zelda", "example.test", "career fair", "Acme"]) expect(body).not.toContain(private_);
    expect(r.events.find((e) => e.event === "ai.intent")).toEqual({ event: "ai.intent", fields: 2, cached: 0, matched: 1, outcome: "OK" });
    expect(r.events.find((e) => e.event === "ai.equivalence")).toEqual({ event: "ai.equivalence", fields: 2, matched: 1, modelMatched: 1, outcome: "OK" });
    expect([...store.values()].sort()).toEqual(["NONE", "RELOCATION"]);

    // The next run reads the cache and makes no classifier call.
    const again = await run(store);
    expect(again.sent.filter((s) => s.body.messages[0]?.content.startsWith("You classify"))).toHaveLength(0);
    expect(again.fake.values.get("#move")).toBe("I am up for it");
  });
});
