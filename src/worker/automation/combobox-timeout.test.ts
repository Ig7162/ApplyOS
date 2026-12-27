import { describe, expect, it } from "vitest";
import type { AiSession } from "../ai/session";
import { runAiStep, type AiCandidate } from "./ai-step";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { ActionError, GuardedActor } from "./greenhouse/actions";

const LABEL = "What is your preferred tool?";
const spec = (extra: Partial<FakeFieldSpec> = {}): FakeFieldSpec => ({ selector: "#q", label: LABEL, kind: "combobox", required: true, menu: ["Hammer", "Saw"], ...extra });
const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const actorFor = (s: FakeFieldSpec, fieldTimeoutMs: number, optionWaitMs: number) => {
  const fake = createFakeGreenhousePage([s]);
  return { fake, actor: new GuardedActor(fake.page, { fieldTimeoutMs, optionWaitMs, sleep: realSleep, stuckGraceMs: 20 }) };
};
const candidate = (actor: GuardedActor): AiCandidate => ({
  question: { id: "#q", label: LABEL, kind: "combobox", required: true, multi: false },
  loadOptions: () => actor.listComboboxOptions("#q"),
  apply: (a) => actor.pickComboboxOption("#q", a[0] ?? "", []),
});
const session = (answer: () => ReturnType<AiSession["ask"]>): AiSession => ({
  context: { candidate: { name: "Z", education: [], experience: [], skills: [], projects: [], certifications: [], links: [], commonAnswers: {} }, job: { company: "Acme", title: "Engineer" } },
  facts: { workAuthorization: true, sponsorship: true, relocation: true, previouslyEmployed: true },
  ask: answer,
  usage: () => ({ calls: 1, byProvider: {} }),
});
const pickSaw: AiSession["ask"] = async () => ({
  ok: true,
  provider: "groq",
  text: JSON.stringify({ answers: [{ id: "q1", answer: "Saw", confidence: "high", reason: "r" }] }),
});

async function run(ai: AiSession, c: AiCandidate) {
  const events: Array<Record<string, unknown>> = [];
  const result = await runAiStep(ai, [c], {
    signal: new AbortController().signal,
    log: (event, data) => void events.push({ event, ...data }),
    filled: async (ids) => new Set(ids),
  });
  return { result, field: events.find((e) => e.event === "ai.field") };
}

describe("AI-chosen combobox options", () => {
  it("waits out a menu that takes ~3 s to list, then picks the model's choice", async () => {
    const { fake, actor } = actorFor(spec({ menuDelayMs: 3000 }), 1000, 2000);
    const { result, field } = await run(session(() => pickSaw("FAST", [], 1, new AbortController().signal)), candidate(actor));
    expect(field).toMatchObject({ outcome: "AI_FILLED" });
    expect([...result.answered]).toEqual(["#q"]);
    expect(fake.actions.filter((a) => a.type === "click").map((a) => a.detail)).toEqual(["Saw"]);
  }, 15_000);

  it("logs APPLY_TIMEOUT with the stage and step when the page hangs", async () => {
    const { actor } = actorFor(spec({ hang: true }), 30, 10);
    const { field } = await run(session(() => pickSaw("FAST", [], 1, new AbortController().signal)), candidate(actor));
    expect(field).toMatchObject({ outcome: "AI_ERROR", provider: "none", code: "APPLY_TIMEOUT", stage: "options", step: "open" });
  });

  it("logs AI_TIMEOUT when the model is the slow part", async () => {
    const { actor } = actorFor(spec(), 200, 10);
    const slow = session(async () => ({ ok: false, code: "TIMEOUT", provider: "groq" }));
    const { field } = await run(slow, candidate(actor));
    expect(field).toMatchObject({ outcome: "AI_ERROR", provider: "groq", code: "AI_TIMEOUT", stage: "model" });
  });

  it("pickComboboxBy takes the range from the listed options and names the step on a hang", async () => {
    const { fake, actor } = actorFor(spec({ menu: ["2.0-2.9", "3.0-4.0"] }), 500, 10);
    await actor.pickComboboxBy("#q", "3.4", (texts) => texts.indexOf("3.0-4.0"));
    expect(fake.actions.filter((a) => a.type === "click").map((a) => a.detail)).toEqual(["3.0-4.0"]);
    const hung = actorFor(spec({ hang: true }), 30, 10);
    await expect(hung.actor.pickComboboxBy("#q", "3.4", () => 0)).rejects.toBeInstanceOf(ActionError);
  });
});

describe("consecutive comboboxes whose menu stays open", () => {
  const three = ["#a", "#b", "#c"].map((selector) => spec({ selector, coveredByOpenMenu: true }));

  it("closes each listed menu so the next field can be opened", async () => {
    const fake = createFakeGreenhousePage(three);
    const actor = new GuardedActor(fake.page, { fieldTimeoutMs: 100, optionWaitMs: 10, sleep: realSleep, stuckGraceMs: 20 });
    for (const s of three) expect(await actor.listComboboxOptions(s.selector)).toEqual(["Hammer", "Saw"]);
  });

  it("closes a menu left open by a failed pick before listing the next field", async () => {
    const fake = createFakeGreenhousePage(three);
    const actor = new GuardedActor(fake.page, { fieldTimeoutMs: 100, optionWaitMs: 10, sleep: realSleep, stuckGraceMs: 20 });
    await expect(actor.pickComboboxOption("#a", "Wrench", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(await actor.listComboboxOptions("#b")).toEqual(["Hammer", "Saw"]);
  });
});
