import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "@/domain/candidate-answers";
import { createAshbyFiller } from "./ashby-filler";
import { checkboxField, createFakeAshbyPage, resumeField, textField } from "./fake-ashby-page";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createFakeLeverPage, type LeverFieldSpec } from "./fake-lever-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import { createLeverFiller } from "./lever-filler";
import type { FillerContext, FormFiller, PageLike, StepResult } from "./types";

const answers: CandidateAnswers = { fullName: "Zelda Quimby", email: "z@example.test", languages: ["English", "Spanish"] };
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 80, optionWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0 };
const LABEL = "Language Skill(s) (Check all that apply)✱";
const OPTIONS = ["English (ENG)", "Spanish (SPA)", "French (FRA)"];
const boxes = OPTIONS.map((_, i) => `#lang${i}`);

async function handoffs(filler: FormFiller, page: PageLike, jobUrl: string, a: CandidateAnswers) {
  const ctx: FillerContext = {
    page, jobUrl, signal: new AbortController().signal,
    profile: { fullName: a.fullName, email: a.email, answers: a, resume: { name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") } },
  };
  const reasons: string[] = [];
  for await (const step of filler.run(ctx) as AsyncGenerator<StepResult>) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    reasons.push(step.reason);
    if (step.reason === "FINAL_REVIEW") break;
  }
  return reasons;
}

describe("Lever language checkboxes", () => {
  const specs = (): LeverFieldSpec[] => [
    { selector: 'input[name="name"]', name: "name", label: "Full name✱", kind: "text", required: true },
    { selector: boxes[0] ?? "", name: "cards[a][field0]", label: LABEL, kind: "checkboxes", required: true, options: OPTIONS, optionSelectors: boxes },
  ];

  it("ticks every saved language", async () => {
    const fake = createFakeLeverPage(specs());
    expect(await handoffs(createLeverFiller(fast), fake.page, "https://jobs.lever.co/acme/1", answers)).toEqual(["FINAL_REVIEW"]);
    expect([...fake.checked]).toEqual(["#lang0", "#lang1"]);
  });

  it("hands off when none match", async () => {
    const fake = createFakeLeverPage(specs());
    const reasons = await handoffs(createLeverFiller(fast), fake.page, "https://jobs.lever.co/acme/1", { ...answers, languages: ["Hindi"] });
    expect(reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(fake.checked.size).toBe(0);
  });
});

describe("Greenhouse language questions", () => {
  const URL_ = "https://job-boards.greenhouse.io/acme/jobs/1";

  it("ticks the boxes of a checkbox group", async () => {
    const specs: FakeFieldSpec[] = [{ selector: "#lang0", label: LABEL, kind: "checkboxes", required: true, options: OPTIONS, optionSelectors: boxes }];
    const fake = createFakeGreenhousePage(specs);
    // The fake reports a group as filled once any box is ticked, like the real enumeration.
    const evaluate = fake.page.evaluate.bind(fake.page);
    fake.page.evaluate = (async (fn: never, arg: never) => {
      const out: unknown = await evaluate(fn, arg);
      return Array.isArray(out) ? out.map((f: { kind: string }) => (f.kind === "checkboxes" ? { ...f, filled: fake.checked.size > 0 } : f)) : out;
    }) as PageLike["evaluate"];
    expect(await handoffs(createGreenhouseFiller(fast), fake.page, URL_, answers)).toEqual(["FINAL_REVIEW"]);
    expect([...fake.checked]).toEqual(["#lang0", "#lang1"]);
  });

  it("picks each language in a multi-select without backspacing an empty box", async () => {
    const fake = createFakeGreenhousePage([{ selector: "#langs", label: LABEL, kind: "combobox", required: true, multi: true, allOptions: OPTIONS }]);
    await handoffs(createGreenhouseFiller(fast), fake.page, URL_, answers);
    expect(fake.actions.filter((a) => a.type === "click").map((a) => a.detail)).toEqual(["English (ENG)", "Spanish (SPA)"]);
    expect(fake.actions.findIndex((a) => a.type === "press")).toBe(-1);
  });
});

describe("Ashby language checkboxes", () => {
  it("ticks every saved language", async () => {
    const entry = checkboxField("What languages do you speak?", OPTIONS, true);
    const fake = createFakeAshbyPage([resumeField(), textField("Name", true), entry]);
    await handoffs(createAshbyFiller(fast), fake.page, "https://jobs.ashbyhq.com/acme/1", answers);
    expect(entry.querySelectorAll("input").map((i) => i.checked)).toEqual([true, true, false]);
  });
});
