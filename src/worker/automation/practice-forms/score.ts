import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { createAiRuntime, type AiSession } from "../../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch } from "../../ai/test-fakes";
import { createAshbyFiller } from "../ashby-filler";
import { createGreenhouseFiller } from "../greenhouse-filler";
import { createLeverFiller } from "../lever-filler";
import type { FillerContext, FormFiller } from "../types";
import { ASHBY_FORMS } from "./ashby";
import { ANSWERS, EEO, RESUME, TODAY } from "./candidate";
import { GREENHOUSE_FORMS } from "./greenhouse";
import { LEVER_FORMS } from "./lever";
import { practicePage } from "./pages";
import type { PracticeForm, PracticeQuestion, PracticeSite } from "./types";

/**
 * Scores the real fillers on the practice forms: no browser, no network, no model. A stand-in for the AI step drafts
 * the essay questions and says "I don't know" to everything else, so the score shows what the rules do by themselves.
 */

export const PRACTICE_FORMS: readonly PracticeForm[] = [...GREENHOUSE_FORMS, ...LEVER_FORMS, ...ASHBY_FORMS];

const DRAFT = "I built the test suite at Harbor Labs and want to keep doing work like it.";

/**
 * right: holds an answer that fits. yours: rightly left to the candidate. missed: the saved answers settle it and it was
 * left blank. wrong: holds something it should not.
 */
export type Verdict = "right" | "yours" | "missed" | "wrong";

export interface QuestionScore {
  question: PracticeQuestion;
  verdict: Verdict;
  held: string[];
}

export interface FormScore {
  form: PracticeForm;
  questions: QuestionScore[];
  /** alone: ready for review with nobody asked. asks: stopped only for what the candidate alone knows. stuck: missed, wrong or never ready. */
  finish: "alone" | "asks" | "stuck";
  /** Why the run never got to the final review, when it did not. */
  error?: string;
}

export interface SiteScore {
  site: PracticeSite;
  forms: number;
  required: number;
  right: number;
  yours: number;
  missed: number;
  wrong: number;
  alone: number;
  asks: number;
  stuck: number;
}

const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 400, optionWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0, stuckGraceMs: 20 };
const FILLERS: Record<PracticeSite, () => FormFiller> = { greenhouse: () => createGreenhouseFiller(fast), lever: () => createLeverFiller(fast), ashby: () => createAshbyFiller(fast) };

/** Runs `work` with the clock set to TODAY and ticking, so ages, terms and years of experience never drift. */
async function onScoringDay<T>(work: () => Promise<T>): Promise<T> {
  const Real = globalThis.Date;
  const shift = Real.parse(TODAY) - Real.now();
  class Shifted extends Real {
    constructor(...args: unknown[]) {
      super(...((args.length === 0 ? [Real.now() + shift] : args) as [number]));
    }
    static override now(): number {
      return Real.now() + shift;
    }
  }
  globalThis.Date = Shifted as DateConstructor;
  try {
    return await work();
  } finally {
    globalThis.Date = Real;
  }
}

function standInAi(form: PracticeForm): AiSession {
  const essays = new Set(form.questions.filter((q) => q.yours === "essay").map((q) => normalizeLabel(q.label)));
  const draft = (label: string) => ({ answer: essays.has(normalizeLabel(label)) ? DRAFT : null, confidence: "high", usedFacts: [] });
  const { fetch } = fakeFetch((req) => {
    const data = JSON.parse(req.body.messages[1]?.content.replace(/^DATA:\n/, "") ?? "{}") as { question?: { label: string }; questions?: Array<{ id: string; label: string; options?: string[] }> };
    if (data.question) return completion(JSON.stringify(draft(data.question.label)));
    const choices = data.questions?.some((q) => q.options);
    return completion(JSON.stringify({ answers: choices ? [] : (data.questions ?? []).map((q) => ({ id: q.id, ...draft(q.label) })) }));
  });
  const runtime = createAiRuntime(aiEnv(), { fetch, redis: fakeCounters(), clock: fakeClock() });
  if (!runtime) throw new Error("no AI runtime");
  return runtime.createSession("practice", buildAiContext({ resume: RESUME, answers: ANSWERS, job: { company: form.company, title: "Software Engineer" } }), knownFacts(ANSWERS), "FORM");
}

const plain = (v: string): string => normalizeLabel(v) || v;

/** What the form ended up with against what it should hold. */
export function judge(q: PracticeQuestion, held: readonly string[]): Verdict {
  if (held.length === 0) return q.want ? "missed" : "yours";
  if (q.yours === "essay" && held.every((v) => v === DRAFT)) return "right";
  const fits = [...(q.want ?? []), ...(q.ok ?? [])].map(plain);
  return held.every((v) => fits.includes(plain(v))) ? "right" : "wrong";
}

export async function scoreForm(form: PracticeForm): Promise<FormScore> {
  return onScoringDay(async () => {
    const practice = practicePage(form);
    const ctx: FillerContext = {
      page: practice.page, jobUrl: practice.url, signal: new AbortController().signal, eeo: EEO, ai: standInAi(form),
      profile: {
        fullName: RESUME.basics.fullName, email: RESUME.basics.email, answers: { ...ANSWERS, employerName: form.company, appliedCompanyKeys: new Set<string>(), ...(form.abroad ? { jobOutsideUS: true } : {}) },
        resume: { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") },
      },
    };
    let asked = false;
    let ready = false;
    let error: string | undefined;
    try {
      for await (const step of FILLERS[form.site]().run(ctx)) {
        if (step.kind !== "NEEDS_HUMAN") continue;
        ready = step.reason === "FINAL_REVIEW";
        if (ready) break;
        asked = true;
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    const questions = form.questions.map((question, i): QuestionScore => {
      const held = practice.held(i);
      return { question, held, verdict: judge(question, held) };
    });
    const bad = questions.some((q) => q.verdict === "wrong" || (q.verdict === "missed" && q.question.required));
    return { form, questions, finish: bad || !ready ? "stuck" : asked ? "asks" : "alone", ...(error ? { error } : {}) };
  });
}

export async function scoreAll(forms: readonly PracticeForm[] = PRACTICE_FORMS): Promise<FormScore[]> {
  const scores: FormScore[] = [];
  // One at a time: the clock is shared.
  for (const form of forms) scores.push(await scoreForm(form));
  return scores;
}

/** Per site. Counts are of required questions, except `wrong`, which counts every question. */
export function bySite(scores: readonly FormScore[]): SiteScore[] {
  return (["greenhouse", "lever", "ashby"] as const).flatMap((site) => {
    const mine = scores.filter((s) => s.form.site === site);
    if (mine.length === 0) return [];
    const required = mine.flatMap((s) => s.questions.filter((q) => q.question.required));
    const count = (v: Verdict) => required.filter((q) => q.verdict === v).length;
    const finish = (f: FormScore["finish"]) => mine.filter((s) => s.finish === f).length;
    return [{
      site, forms: mine.length, required: required.length, right: count("right"), yours: count("yours"), missed: count("missed"),
      wrong: mine.flatMap((s) => s.questions).filter((q) => q.verdict === "wrong").length, alone: finish("alone"), asks: finish("asks"), stuck: finish("stuck"),
    }];
  });
}

export function scoreTable(sites: readonly SiteScore[]): string {
  const row = (s: SiteScore) =>
    `| ${s.site} | ${s.forms} | ${s.required} | ${s.right} | ${s.yours} | ${s.missed} | ${s.wrong} | ${s.alone} | ${s.asks} | ${s.stuck} |`;
  return [
    "| Site | Forms | Required questions | Right | Left to you, rightly | Missed | Wrong (any question) | Finishes alone | Finishes after asking you | Does not finish |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...sites.map(row),
  ].join("\n");
}

/** Every miss and wrong answer, one line each. */
export function scoreDetails(scores: readonly FormScore[], optional = false): string[] {
  return scores.flatMap((s) => [
    ...(s.error ? [`${s.form.site} ${s.form.company}: ${s.error}`] : []),
    ...s.questions
      .filter((q) => q.verdict === "wrong" || (q.verdict === "missed" && (optional || q.question.required)))
      .map((q) => `${q.verdict}${q.question.required ? "" : " (optional)"} | ${s.form.site} ${s.form.company} | ${q.question.kind} | ${q.question.label.slice(0, 110)}${q.held.length > 0 ? ` = ${q.held.join("; ")}` : ""}`),
  ]);
}
