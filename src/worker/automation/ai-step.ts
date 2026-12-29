import { isSetupFactQuestion } from "@/domain/setup-questions";
import { isFollowUpLabel } from "@/domain/follow-up";
import { isOpenDegreeChoice } from "@/domain/degree-choice";
import {
  aiBlockReason,
  isHindsightQuestion,
  buildChoiceMessages,
  buildDraftBatchMessages,
  buildWriteMessages,
  chunkByBudget,
  isTextKind,
  judgedChoice,
  MAX_AI_OPTIONS,
  parseChoiceReply,
  parseDraftBatch,
  parseWriteReply,
  type AiQuestion,
  type DraftNotes,
  type DraftProblem,
  type ChatMessage,
  type WriteReply,
  withCorrection,
  withPosting,
} from "@/domain/ai-answer";
import { reportEntry, type FillReportEntry } from "@/domain/fill-report";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { isAboutAnotherParty } from "@/domain/other-party";
import { estimateTokens } from "@/domain/ai-pacing";
import type { AiSession } from "../ai/session";
import type { AiTask, ProviderName } from "../ai/providers";
import { ActionError } from "./greenhouse/actions";
import type { AutomationLog } from "./types";

/**
 * The AI pass every filler runs after its rules. It never touches the page itself: each candidate brings its own guarded
 * actions. Logs carry labels, kinds, outcomes and provider names only, never prompts or answers.
 */

/** Questions about somebody else: nothing about the candidate belongs there. */
const ABOUT_OTHERS = /\b(references?|referrer|referred by|emergency|supervisor|manager|recruiter)\b/;

/** A box with no question in it: there is nothing to answer, so an optional one stays blank. */
const OPEN_BOX = /\b(anything else|additional (information|comments?|details|notes)|other (comments?|information)|comments?)\b/;

/**
 * An optional field the rules had nothing for. The AI may answer it too (an adapter's required ones go to the user when
 * it cannot; these are simply left blank). What may be asked at all is still aiBlockReason's.
 */
export const optionalForAi = (field: { required: boolean; label: string }, outcome: string | undefined): boolean =>
  !field.required && (outcome === "SKIPPED" || outcome === "DEGRADED:NO_OPTION") && !ABOUT_OTHERS.test(normalizeLabel(field.label)) && !isAboutAnotherParty(field.label) && !OPEN_BOX.test(normalizeLabel(field.label));

export interface AiCandidate {
  question: AiQuestion;
  /** Reads the choices of a dropdown that only shows them once opened. */
  loadOptions?: () => Promise<string[]>;
  /** Writes the accepted answer (option texts, or the one draft) through the filler's guarded actor. */
  apply: (answer: string[]) => Promise<void>;
}

export interface AiStepResult {
  /** Ids whose field now holds the AI's answer. */
  answered: Set<string>;
  /** Ids for the UNKNOWN_ABOUT_YOU note. */
  unknown: Set<string>;
  /** Their labels, for the review message. */
  labels: string[];
  /** What was written per answered id, so the last check before the handoff can compare and write it once more. */
  written: Map<string, { expected: string[]; write(): Promise<void> }>;
}

type Outcome = "AI_FILLED" | "AI_DRAFT" | "AI_DECLINED" | "AI_BLOCKED" | "AI_ERROR";

const labelForLog = (label: string): string => label.replace(/\s+/g, " ").trim().slice(0, 90);
const WRITE_MAX_TOKENS = 1500;
const TOKENS_PER_EXTRA_DRAFT = 500;
export const MAX_BATCH_CHOICES = 20;
/** Fewer than choices: each draft is long, and one reply has to arrive inside the request timeout. */
export const MAX_BATCH_DRAFTS = 10;

const choiceMaxTokens = (n: number): number => Math.min(2000, 600 + 120 * n);
const draftMaxTokens = (n: number): number => WRITE_MAX_TOKENS + TOKENS_PER_EXTRA_DRAFT * Math.max(0, n - 1);

type Confidence = "high" | "medium" | "low";
/** What the model's reply says about one field. */
type Verdict =
  | { kind: "ANSWER"; values: string[]; confidence?: Confidence; check?: boolean; notes?: DraftNotes }
  | { kind: "UNSUPPORTED"; code: DraftProblem; rest?: string; restNotes?: DraftNotes }
  | { kind: "DECLINED" }
  | { kind: "INVALID" };
/** A field with the short id it has in the prompt. */
interface Item {
  candidate: AiCandidate;
  question: AiQuestion;
}

/** How one kind of field is asked in a batch. */
interface Batch {
  task: AiTask;
  maxItems: number;
  maxTokens: (n: number) => number;
  messages: (questions: AiQuestion[]) => ChatMessage[];
  /** By prompt id; null = the whole reply is unreadable. */
  read: (text: string, questions: AiQuestion[]) => Map<string, Verdict> | null;
  /** Takes a reply the honesty checks refused, instead of reporting it: it is asked for once more. */
  blocked?: (item: Item, refusal: { code: DraftProblem; rest?: string; restNotes?: DraftNotes }, provider: ProviderName | null) => void;
}

// A draft's confidence only decides the "Check this" mark: the gate's own confidence test is about choices.
const draftVerdict = (r: WriteReply): Verdict => (r.kind === "DRAFT" ? { kind: "ANSWER", values: [r.text], notes: r.notes, ...(r.confidence !== "high" ? { check: true } : {}) } : r.kind === "INVALID" ? { kind: "UNSUPPORTED", code: "UNUSABLE_DRAFT" } : r);

/** Which part failed: the model call, or one of the page actions around it. */
type Stage = "model" | "options" | "apply" | "refill";

export async function runAiStep(
  ai: AiSession,
  candidates: AiCandidate[],
  opts: {
    signal: AbortSignal;
    log: AutomationLog;
    /** Read-only: which of these ids hold a value now. */
    filled: (ids: string[]) => Promise<Set<string>>;
    /** The job description, when captured. Sent with essay questions only (choice calls run on a small token budget). */
    posting?: string | null;
    /** Review entries for the answers that stuck. */
    report?: (entry: FillReportEntry) => void;
  },
): Promise<AiStepResult> {
  const { signal, log } = opts;
  // A follow-up belongs to the answer above it (domain/follow-up.ts): never the model's.
  candidates = candidates.filter((c) => !isFollowUpLabel(c.question.label));
  const answered = new Set<string>();
  /** Required written questions the model was asked and left, or could only answer with something invented. */
  const unknown = new Set<string>();
  const leftToUser = (q: AiQuestion) => {
    if (isTextKind(q.kind) && q.required) unknown.add(q.id);
  };
  const labels: string[] = [];
  const written: AiStepResult["written"] = new Map();
  const counts = { filled: 0, drafted: 0, declined: 0 };
  const report = (q: AiQuestion, outcome: Outcome, provider: ProviderName | null, code?: string, at?: { stage: Stage; step?: string }) => {
    if (outcome === "AI_DECLINED") counts.declined += 1;
    log("ai.field", {
      label: labelForLog(q.label),
      kind: q.kind,
      outcome,
      provider: provider ?? "none",
      ...(code ? { code } : {}),
      ...(at ? { stage: at.stage } : {}),
      ...(at?.step ? { step: at.step } : {}),
    });
  };
  // A timeout says whose it was: AI_TIMEOUT for the model, APPLY_TIMEOUT for the page.
  const modelError = (q: AiQuestion, provider: ProviderName | null, code: string) =>
    report(q, "AI_ERROR", provider, code === "TIMEOUT" ? "AI_TIMEOUT" : code, { stage: "model" });
  const pageError = (q: AiQuestion, provider: ProviderName | null, e: ActionError, stage: Stage) =>
    report(q, "AI_ERROR", provider, e.code === "TIMEOUT" ? "APPLY_TIMEOUT" : e.code, { stage, ...(e.step ? { step: e.step } : {}) });

  const applied: Array<{ candidate: AiCandidate; answer: string[]; provider: ProviderName; confidence?: "high" | "medium" | "low"; check: boolean; notes?: DraftNotes | undefined }> = [];
  const tryApply = async (candidate: AiCandidate, answer: string[], provider: ProviderName, confidence?: "high" | "medium" | "low", check = false, notes?: DraftNotes) => {
    try {
      await candidate.apply(answer);
      applied.push({ candidate, answer, provider, ...(confidence ? { confidence } : {}), notes, check: check || (confidence !== undefined && confidence !== "high") || (notes?.vague?.length ?? 0) > 0 });
    } catch (e) {
      signal.throwIfAborted();
      if (!(e instanceof ActionError)) throw e;
      pageError(candidate.question, provider, e, "apply");
    }
  };

  const choices: AiCandidate[] = [];
  const texts: AiCandidate[] = [];
  for (const c of candidates) {
    signal.throwIfAborted();
    let q = c.question;
    if (aiBlockReason(q, ai.facts) !== null || isHindsightQuestion(q.label) || isSetupFactQuestion(q.label) || isOpenDegreeChoice(q.label, q.options)) {
      report(q, "AI_BLOCKED", null);
      continue;
    }
    if (isTextKind(q.kind)) {
      texts.push(c);
      continue;
    }
    if (!q.options && c.loadOptions) {
      try {
        q = { ...q, options: await c.loadOptions() };
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof ActionError)) throw e;
        pageError(q, null, e, "options");
        continue;
      }
      // The options themselves can reveal a consent or self-ID question.
      if (aiBlockReason(q, ai.facts) !== null || isHindsightQuestion(q.label) || isSetupFactQuestion(q.label) || isOpenDegreeChoice(q.label, q.options)) {
        report(q, "AI_BLOCKED", null);
        continue;
      }
    }
    // Nothing to choose from, or a list too long to be a screening question (countries, schools).
    if (!q.options || q.options.length === 0 || q.options.length > MAX_AI_OPTIONS) {
      report(q, "AI_DECLINED", null);
      continue;
    }
    choices.push({ ...c, question: q });
  }

  /** One model call about these fields; accepted answers are written. False = nothing usable came back. */
  const askChunk = async (batch: Batch, chunk: Item[], onFailure: "report" | "leave") => {
    const questions = chunk.map((i) => i.question);
    const res = await ai.ask(batch.task, batch.messages(questions), batch.maxTokens(chunk.length), signal);
    const verdicts = res.ok ? batch.read(res.text, questions) : null;
    if (!verdicts) {
      const code = res.ok ? "INVALID_REPLY" : res.code;
      if (onFailure === "report") {
        for (const { candidate } of chunk) {
          if (res.ok) report(candidate.question, "AI_ERROR", res.provider, code);
          else modelError(candidate.question, res.provider, code);
        }
      }
      return { ok: false, code, provider: res.provider };
    }
    for (const { candidate, question } of chunk) {
      signal.throwIfAborted();
      const verdict = verdicts.get(question.id) ?? { kind: "DECLINED" };
      if (verdict.kind === "ANSWER") await tryApply(candidate, verdict.values, res.provider as ProviderName, verdict.confidence, verdict.check, verdict.notes);
      else if (verdict.kind === "DECLINED") {
        leftToUser(question);
        report(candidate.question, "AI_DECLINED", res.provider);
      }
      else if (verdict.kind === "UNSUPPORTED" && batch.blocked) batch.blocked({ candidate, question }, verdict, res.provider);
      else if (verdict.kind === "UNSUPPORTED") report(candidate.question, "AI_BLOCKED", res.provider, verdict.code);
      else report(candidate.question, "AI_ERROR", res.provider, "INVALID_REPLY");
    }
    return { ok: true, code: null, provider: res.provider };
  };

  /**
   * All fields of one kind in as few calls as the token budget allows. A chunk that fails as a whole is asked again
   * field by field while the call caps allow; a lone field has no smaller request to fall back to.
   */
  const runBatch = async (batch: Batch, fields: AiCandidate[], prefix: string) => {
    if (fields.length === 0) return;
    // Short ids: selectors are meaningless to the model and waste tokens.
    const items = fields.map((candidate, i): Item => ({ candidate, question: { ...candidate.question, id: `${prefix}${i + 1}` } }));
    const chunks = chunkByBudget(items, {
      maxItems: batch.maxItems,
      budget: ai.tokenBudget?.(batch.task),
      cost: (chunk) =>
        estimateTokens(
          batch.messages(chunk.map((i) => i.question)).reduce((sum, m) => sum + m.content.length, 0),
          batch.maxTokens(chunk.length),
        ),
    });
    let provider: ProviderName | null = null;
    let outcome: "OK" | "FALLBACK" | "FAILED" = "OK";
    let capped = false;
    for (const chunk of chunks) {
      signal.throwIfAborted();
      const single = chunk.length === 1;
      const res = await askChunk(batch, chunk, single ? "report" : "leave");
      provider = res.provider ?? provider;
      if (res.ok) continue;
      if (single) {
        outcome = "FAILED";
        continue;
      }
      outcome = "FALLBACK";
      capped ||= res.code === "CAP";
      for (const item of chunk) {
        signal.throwIfAborted();
        if (capped) report(item.candidate.question, "AI_ERROR", res.provider, "CAP", { stage: "model" });
        else capped = (await askChunk(batch, [item], "report")).code === "CAP";
      }
    }
    log("ai.batch", { fields: items.length, chunks: chunks.length, provider: provider ?? "none", outcome });
  };

  await runBatch(
    {
      task: "FAST",
      maxItems: MAX_BATCH_CHOICES,
      maxTokens: choiceMaxTokens,
      messages: (qs) => buildChoiceMessages(ai.context, qs),
      read: (text, qs) => {
        const confidences = new Map<string, Confidence>();
        const accepted = parseChoiceReply(text, qs, confidences);
        if (!accepted) return null;
        return new Map(
          qs.map((q): [string, Verdict] => {
            const values = accepted.get(q.id);
            const confidence = confidences.get(q.id);
            if (!values) return [q.id, { kind: "DECLINED" }];
            const judged = judgedChoice(q, values, ai.context);
            if (judged.kind === "REFUSE") return [q.id, { kind: "UNSUPPORTED", code: "UNSUPPORTED_ANSWER" }];
            return [q.id, { kind: "ANSWER", values: judged.values, ...(confidence ? { confidence } : {}), ...(judged.check ? { check: true } : {}) }];
          }),
        );
      },
    },
    choices,
    "q",
  );

  const writeContext = withPosting(ai.context, opts.posting);
  const refused: Array<Item & { code: DraftProblem; rest?: string; restNotes?: DraftNotes; provider: ProviderName | null }> = [];
  const essays: Batch = {
      task: "WRITE",
      maxItems: MAX_BATCH_DRAFTS,
      maxTokens: draftMaxTokens,
      // One essay keeps the one-question prompt: the same request, a simpler reply to get right.
      messages: ([first, ...rest]) =>
        first && rest.length === 0 ? buildWriteMessages(writeContext, first) : buildDraftBatchMessages(writeContext, first ? [first, ...rest] : []),
      read: (text, qs) => {
        const [first, ...rest] = qs;
        if (first && rest.length === 0) {
          const reply = parseWriteReply(text, first, writeContext);
          return new Map([[first.id, draftVerdict(reply)]]);
        }
        const replies = parseDraftBatch(text, qs, writeContext);
        return replies ? new Map([...replies].map(([id, r]): [string, Verdict] => [id, draftVerdict(r)])) : null;
      },
  };
  await runBatch({ ...essays, blocked: (item, { code, rest, restNotes }, provider) => refused.push({ ...item, code, provider, ...(rest ? { rest } : {}), ...(restNotes ? { restNotes } : {}) }) }, texts, "d");

  // One more try for the drafts the checks refused, all in one call. The checks are the same; no third try: what then
  // passes of either draft, without the sentences that claimed too much, is written for the user to look at.
  if (refused.length > 0) {
    signal.throwIfAborted();
    const questions = refused.map((r) => r.question);
    const res = await ai.ask(essays.task, withCorrection(essays.messages(questions), refused.map((r) => ({ id: r.question.id, code: r.code }))), essays.maxTokens(refused.length), signal);
    const verdicts = res.ok ? essays.read(res.text, questions) : null;
    for (const { candidate, question, code, rest, restNotes, provider } of refused) {
      signal.throwIfAborted();
      const verdict = verdicts?.get(question.id);
      if (res.ok && verdict?.kind === "ANSWER") await tryApply(candidate, verdict.values, res.provider as ProviderName, verdict.confidence, verdict.check, verdict.notes);
      else {
        const again = verdict?.kind === "UNSUPPORTED" && verdict.rest ? verdict : null;
        const left = again?.rest ?? rest;
        const by = res.provider ?? provider;
        if (left && by) {
          await tryApply(candidate, [left], by, "medium", true, again ? again.restNotes : restNotes);
          continue;
        }
        leftToUser(question);
        report(candidate.question, "AI_BLOCKED", by, verdict?.kind === "UNSUPPORTED" ? verdict.code : code);
      }
    }
  }

  // Same verification as the rule fills: read back, refill a lost value once, read again.
  if (applied.length > 0) {
    const ids = applied.map((a) => a.candidate.question.id);
    let now = await opts.filled(ids);
    const lost = applied.filter((a) => !now.has(a.candidate.question.id));
    for (const { candidate, answer, provider } of lost) {
      signal.throwIfAborted();
      try {
        await candidate.apply(answer);
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof ActionError)) throw e;
        pageError(candidate.question, provider, e, "refill");
      }
    }
    if (lost.length > 0) now = await opts.filled(ids);
    for (const { candidate, answer, provider, confidence, check, notes } of applied) {
      const q = candidate.question;
      if (!now.has(q.id)) {
        report(q, "AI_ERROR", provider, "NOT_STUCK");
        continue;
      }
      answered.add(q.id);
      written.set(q.id, { expected: answer, write: () => candidate.apply(answer) });
      labels.push(labelForLog(q.label));
      const draft = isTextKind(q.kind);
      counts[draft ? "drafted" : "filled"] += 1;
      report(q, draft ? "AI_DRAFT" : "AI_FILLED", provider);
      const entry = reportEntry({ label: q.label, kind: q.kind, required: q.required, outcome: draft ? "AI_DRAFT" : "AI_FILLED", source: "ai", value: answer, ...(check ? { flag: "check" as const } : {}), ...(notes ? { from: notes } : {}) });
      opts.report?.(confidence ? { ...entry, confidence } : entry);
    }
  }

  const usage = ai.usage();
  log("ai.summary", { calls: usage.calls, ...counts, byProvider: Object.entries(usage.byProvider).map(([p, n]) => `${p}:${n}`) });
  return { answered, unknown, labels, written };
}

const DETAIL_MAX_CHARS = 1500;

/** Said when a limit stopped the AI, so questions left blank do not look like ones it could not answer. */
export const AI_LIMIT_WORDS: Record<"DAY" | "RUN", string> = {
  DAY: "Today's AI limit was reached, so some questions were left without a draft. It starts again tomorrow.",
  RUN: "This form used all the AI calls one application may make, so some questions were left without a draft.",
};

/** The handoff message naming what the AI wrote, so the human checks exactly those. Undefined when it wrote nothing. */
export function aiReviewDetail(labels: string[], usage: { capped?: "DAY" | "RUN" } = {}): string | undefined {
  const limit = usage.capped ? AI_LIMIT_WORDS[usage.capped] : "";
  if (labels.length === 0) return limit ? `Review the application and submit it yourself. ${limit}` : undefined;
  const noun = labels.length === 1 ? "answer" : "answers";
  return `Review the application and submit it yourself. ${limit ? `${limit} ` : ""}AI drafted ${labels.length} ${noun}: ${labels.join("; ")}`.slice(0, DETAIL_MAX_CHARS);
}
