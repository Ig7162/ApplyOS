import {
  aiBlockReason,
  buildChoiceMessages,
  buildWriteMessages,
  isTextKind,
  MAX_AI_OPTIONS,
  parseChoiceReply,
  parseWriteReply,
  type AiQuestion,
  withPosting,
} from "@/domain/ai-answer";
import { reportEntry, type FillReportEntry } from "@/domain/fill-report";
import type { AiSession } from "../ai/session";
import type { ProviderName } from "../ai/providers";
import { ActionError } from "./greenhouse/actions";
import type { AutomationLog } from "./types";

/**
 * The AI pass every filler runs after its rules. It never touches the page itself: each candidate brings its own guarded
 * actions. Logs carry labels, kinds, outcomes and provider names only, never prompts or answers.
 */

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
  /** Their labels, for the review message. */
  labels: string[];
}

type Outcome = "AI_FILLED" | "AI_DRAFT" | "AI_DECLINED" | "AI_BLOCKED" | "AI_ERROR";

const labelForLog = (label: string): string => label.replace(/\s+/g, " ").trim().slice(0, 90);
const WRITE_MAX_TOKENS = 1500;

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
  const answered = new Set<string>();
  const labels: string[] = [];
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

  const applied: Array<{ candidate: AiCandidate; answer: string[]; provider: ProviderName; confidence?: "high" | "medium" | "low" }> = [];
  const tryApply = async (candidate: AiCandidate, answer: string[], provider: ProviderName, confidence?: "high" | "medium" | "low") => {
    try {
      await candidate.apply(answer);
      applied.push({ candidate, answer, provider, ...(confidence ? { confidence } : {}) });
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
    if (aiBlockReason(q, ai.facts) !== null) {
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
      if (aiBlockReason(q, ai.facts) !== null) {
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

  if (choices.length > 0) {
    // Short ids: selectors are meaningless to the model and waste tokens.
    const questions = choices.map((c, i) => ({ ...c.question, id: `q${i + 1}` }));
    const res = await ai.ask("FAST", buildChoiceMessages(ai.context, questions), Math.min(2000, 600 + 120 * questions.length), signal);
    const confidences = new Map<string, "high" | "medium" | "low">();
    const accepted = res.ok ? parseChoiceReply(res.text, questions, confidences) : null;
    for (const [i, c] of choices.entries()) {
      signal.throwIfAborted();
      if (!res.ok) modelError(c.question, res.provider, res.code);
      else if (!accepted) report(c.question, "AI_ERROR", res.provider, "INVALID_REPLY");
      else {
        const answer = accepted.get(`q${i + 1}`);
        if (answer) await tryApply(c, answer, res.provider, confidences.get(`q${i + 1}`));
        else report(c.question, "AI_DECLINED", res.provider);
      }
    }
  }

  const writeContext = withPosting(ai.context, opts.posting);
  for (const c of texts) {
    signal.throwIfAborted();
    const res = await ai.ask("WRITE", buildWriteMessages(writeContext, c.question), WRITE_MAX_TOKENS, signal);
    if (!res.ok) {
      modelError(c.question, res.provider, res.code);
      continue;
    }
    const reply = parseWriteReply(res.text, c.question, ai.context);
    if (reply.kind === "DRAFT") await tryApply(c, [reply.text], res.provider);
    else if (reply.kind === "DECLINED") report(c.question, "AI_DECLINED", res.provider);
    else report(c.question, "AI_ERROR", res.provider, "INVALID_REPLY");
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
    for (const { candidate, answer, provider, confidence } of applied) {
      const q = candidate.question;
      if (!now.has(q.id)) {
        report(q, "AI_ERROR", provider, "NOT_STUCK");
        continue;
      }
      answered.add(q.id);
      labels.push(labelForLog(q.label));
      const draft = isTextKind(q.kind);
      counts[draft ? "drafted" : "filled"] += 1;
      report(q, draft ? "AI_DRAFT" : "AI_FILLED", provider);
      const entry = reportEntry({ label: q.label, kind: q.kind, required: q.required, outcome: draft ? "AI_DRAFT" : "AI_FILLED", source: "ai", value: answer });
      opts.report?.(confidence ? { ...entry, confidence } : entry);
    }
  }

  const usage = ai.usage();
  log("ai.summary", { calls: usage.calls, ...counts, byProvider: Object.entries(usage.byProvider).map(([p, n]) => `${p}:${n}`) });
  return { answered, labels };
}

const DETAIL_MAX_CHARS = 1500;

/** The handoff message naming what the AI wrote, so the human checks exactly those. Undefined when it wrote nothing. */
export function aiReviewDetail(labels: string[]): string | undefined {
  if (labels.length === 0) return undefined;
  const noun = labels.length === 1 ? "answer" : "answers";
  return `Review the application and submit it yourself. AI drafted ${labels.length} ${noun}: ${labels.join("; ")}`.slice(0, DETAIL_MAX_CHARS);
}
