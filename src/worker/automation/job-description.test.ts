import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createAiRuntime, type AiSession } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch, type SentRequest } from "../ai/test-fakes";
import { ashbyPostingUrl, createAshbyFiller } from "./ashby-filler";
import { createFakeAshbyPage, essay, resumeField } from "./fake-ashby-page";
import { createFakeGreenhousePage } from "./fake-greenhouse-page";
import { createFakeLeverPage } from "./fake-lever-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import { extractJobDescription } from "./job-description";
import { createLeverFiller, leverPostingUrl } from "./lever-filler";
import type { FillerContext, FormFiller, PageLike, StepResult } from "./types";

const resume: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "z@example.test", location: { country: "US" }, links: [] },
  work: [], education: [], skills: [], certifications: [], projects: [],
};
const answers = buildCandidateAnswers(resume, {});
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 80, optionWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0 };
const POSTING = `Posting-sentinel: the Rocket Skates team builds the Anvil product. ${"We ship often. ".repeat(20)}`;
const WHY = "Why do you want to work at Acme?";

function makeAi(): { ai: AiSession; sent: SentRequest[] } {
  const f = fakeFetch(() => completion(JSON.stringify({ answer: "I want to build the Anvil product.", confidence: "high", usedFacts: [] })));
  const runtime = createAiRuntime(aiEnv(), { fetch: f.fetch, redis: fakeCounters(), clock: fakeClock() });
  if (!runtime) throw new Error("no runtime");
  return { ai: runtime.createSession("u1", buildAiContext({ resume, answers, job: { company: "Acme", title: "Engineer" } }), knownFacts(answers)), sent: f.sent };
}

/** Answers the description read with `text`, and records the URL it was read from. */
function withDescription(page: PageLike, text: string) {
  const readFrom: string[] = [];
  const inner = page.evaluate.bind(page);
  page.evaluate = (async (fn: (arg: unknown) => unknown, arg: unknown) => {
    if (fn !== (extractJobDescription as unknown)) return inner(fn, arg);
    readFrom.push(page.url());
    return text;
  }) as PageLike["evaluate"];
  return readFrom;
}

async function run(filler: FormFiller, page: PageLike, jobUrl: string, ai: AiSession | undefined) {
  const events: string[] = [];
  const ctx: FillerContext = {
    page, jobUrl, signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "z@example.test", answers, resume: { name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") } },
    log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
    ...(ai ? { ai } : {}),
  };
  const steps: StepResult[] = [];
  for await (const step of filler.run(ctx)) {
    steps.push(step);
    if (step.kind === "NEEDS_HUMAN" && step.reason === "FINAL_REVIEW") break;
  }
  return { logged: events.join("\n"), steps };
}

const prompts = (sent: SentRequest[]) => sent.map((r) => r.body.messages.map((m) => m.content).join("\n")).join("\n");

const cases = [
  {
    name: "Greenhouse",
    jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1",
    readFrom: "https://job-boards.greenhouse.io/acme/jobs/1",
    make: () => ({ filler: createGreenhouseFiller(fast), page: createFakeGreenhousePage([{ selector: "#essay", label: WHY, kind: "textarea", required: true }]).page }),
  },
  {
    name: "Lever",
    jobUrl: "https://jobs.lever.co/acme/1",
    readFrom: leverPostingUrl("https://jobs.lever.co/acme/1/apply"),
    make: () => ({ filler: createLeverFiller(fast), page: createFakeLeverPage([{ selector: 'textarea[name="q"]', name: "q", label: WHY, kind: "textarea", required: true }]).page }),
  },
  {
    name: "Ashby",
    jobUrl: "https://jobs.ashbyhq.com/acme/1",
    readFrom: ashbyPostingUrl("https://jobs.ashbyhq.com/acme/1/application"),
    make: () => ({ filler: createAshbyFiller(fast), page: createFakeAshbyPage([resumeField(), essay(WHY, true)]).page }),
  },
];

describe.each(cases)("$name job description", ({ jobUrl, readFrom, make }) => {
  it("reaches the essay request from the posting page, capped, and is never logged", async () => {
    const { filler, page } = make();
    const visited = withDescription(page, `${POSTING}${"x".repeat(9000)}TAIL-BEYOND-CAP`);
    const { ai, sent } = makeAi();
    const r = await run(filler, page, jobUrl, ai);
    expect(visited).toEqual([readFrom]);
    expect(prompts(sent)).toContain("Posting-sentinel");
    expect(prompts(sent)).toContain("facts about the candidate come only from DATA.candidate");
    expect(prompts(sent)).not.toContain("TAIL-BEYOND-CAP");
    expect(r.logged).toContain('.description","found":true');
    expect(r.logged).not.toContain("Posting-sentinel");
  });

  it("still drafts when there is no description", async () => {
    const { filler, page } = make();
    withDescription(page, "");
    const { ai, sent } = makeAi();
    const r = await run(filler, page, jobUrl, ai);
    expect(sent).toHaveLength(1);
    expect(prompts(sent)).not.toContain('"posting"');
    expect(r.logged).toContain('"outcome":"AI_DRAFT"');
  });

  it("is not read at all without an AI provider", async () => {
    const { filler, page } = make();
    const visited = withDescription(page, POSTING);
    await run(filler, page, jobUrl, undefined);
    expect(visited).toEqual([]);
  });
});

describe("Ashby posting visit", () => {
  it("is one bounded try, and the two parts are timed", async () => {
    const jobUrl = "https://jobs.ashbyhq.com/acme/1";
    const { page } = createFakeAshbyPage([resumeField(), essay(WHY, true)]);
    const inner = page.goto.bind(page);
    const gotos: unknown[] = [];
    page.goto = async (u, options) => {
      gotos.push(options);
      if (options) throw new Error("Timeout 10000ms exceeded");
      return inner(u);
    };
    const r = await run(createAshbyFiller(fast), page, jobUrl, makeAi().ai);
    expect(gotos).toEqual([{ waitUntil: "domcontentloaded", timeout: 10_000 }, undefined]);
    expect(r.logged).toMatch(/"event":"ashby.timing","postingMs":\d+,"formMs":\d+/);
    expect(r.steps.at(-1)).toMatchObject({ reason: "FINAL_REVIEW" });
  });
});

describe("extractJobDescription (fake DOM)", () => {
  const node = (innerText: string, noise: string[] = []) => ({ innerText, querySelectorAll: () => noise.map((t) => ({ innerText: t })) });
  function extract(found: Record<string, string[]>, body: ReturnType<typeof node>, bodyFallback: boolean): string {
    const doc = { body, querySelectorAll: (s: string) => (found[s] ?? []).map((t) => node(t)) };
    const rebuilt = new Function("document", `return (${extractJobDescription.toString()})`)(doc) as typeof extractJobDescription;
    return rebuilt({ selectors: [".a", ".b"], bodyFallback, min: 10, usable: 300, max: 40 });
  }

  it("takes the first container with real text, collapsing whitespace and capping", () => {
    expect(extract({ ".a": ["tiny"], ".b": ["The  role\n\n is great.", "y".repeat(100)] }, node(""), false)).toBe(`The role is great. ${"y".repeat(21)}`);
  });

  it("falls back to the page without its navigation and footer only when allowed", () => {
    const body = node("Home Jobs We need an engineer. Footer links", ["Home Jobs", "Footer links"]);
    expect(extract({}, body, true)).toBe("We need an engineer.");
    expect(extract({}, body, false)).toBe("");
  });
});
