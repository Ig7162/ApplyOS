/**
 * The one place a cover letter goes onto a form. It writes only the run's own cover letter field, through the adapter's
 * guarded actor (setInputFiles for a file, fill for a text box): no click, no key press, no other field, never submit.
 */
import { reportEntry } from "@/domain/fill-report";
import type { CoverLetterSource, CoverPayload, CoverSet, FillerContext, StepResult } from "./types";
import { COVER_NEEDED_MESSAGE } from "@/domain/cover-letter";

export interface CoverTarget {
  label: string;
  kind: "file" | "textarea";
  required: boolean;
  /** READ-ONLY: is that same field still on the page? */
  present(): Promise<boolean>;
  /** Through the adapter's actor; throws when it refuses. */
  write(letter: CoverPayload): Promise<void>;
  /** READ-ONLY: does the field hold something now? */
  filled(): Promise<boolean>;
  /** What this same application held in the box when it was parked (the user's own words). */
  parked?: string | undefined;
}

export type CoverOutcome = "COVER_FILLED" | "COVER_SKIPPED" | "COVER_MISSING" | "COVER_FAILED";

export interface CoverSlot {
  /** False when cover letters are off: the field is then treated like any other. */
  readonly on: boolean;
  /** Answers one empty cover letter field and reports it. Never throws, except for an abort. */
  handle(target: CoverTarget): Promise<CoverOutcome>;
  /** The form's cover letter stage is over: with no target there is nowhere to put one. */
  done(): void;
}

const POLLS = 10;
const POLL_MS = 500;

export async function* withCoverLetter(
  ctx: FillerContext,
  sleep: (ms: number) => Promise<void>,
  inner: (slot: CoverSlot) => AsyncGenerator<StepResult>,
): AsyncGenerator<StepResult> {
  const source: CoverLetterSource | undefined = ctx.coverLetter;
  let target: CoverTarget | undefined;
  let passed = false;
  let needed = false;

  const put = async (t: CoverTarget, letter: CoverPayload): Promise<boolean> => {
    try {
      if (!(await t.present())) return false;
      await t.write(letter);
      for (let i = 0; i < POLLS; i++) {
        if (await t.filled()) return true;
        await sleep(POLL_MS);
      }
      return false;
    } catch {
      // Never the error itself: it can quote the letter.
      ctx.signal.throwIfAborted();
      return false;
    }
  };

  const handle = async (t: CoverTarget): Promise<CoverOutcome> => {
    target = t;
    const answer = await source!.forField({ required: t.required });
    ctx.signal.throwIfAborted();
    const base = { label: t.label, kind: t.kind, required: t.required };
    const report = (entry: Parameters<typeof reportEntry>[0]) => ctx.report?.(reportEntry(entry));
    if (answer.kind === "USE") {
      const { letter } = answer;
      const ok = await put(t, letter);
      await source!.used(ok);
      report(
        ok
          ? // A letter nobody read counts as an AI draft (auto-submission's "allow AI essays" applies to it).
            { ...base, outcome: letter.aiUnread ? "AI_DRAFT" : "FILLED", source: letter.aiUnread ? "ai" : "profile", value: t.kind === "file" ? letter.file.name : letter.text }
          : { ...base, outcome: "FAILED", source: "none" },
      );
      return ok ? "COVER_FILLED" : "COVER_FAILED";
    }
    if (t.kind === "textarea" && t.parked && !answer.declined) {
      const ok = await put(t, { text: t.parked, file: { name: "", mimeType: "text/plain", buffer: Buffer.alloc(0) }, aiUnread: false });
      if (ok) {
        report({ ...base, outcome: "FILLED", source: "past_answer", value: t.parked });
        return "COVER_FILLED";
      }
    }
    if (answer.kind === "MISSING") {
      needed = true;
      report({ ...base, outcome: "NEEDS_YOU", source: "none" });
      return "COVER_MISSING";
    }
    report({ ...base, outcome: "SKIPPED", source: "none" });
    return "COVER_SKIPPED";
  };

  const set = async (letter: CoverPayload): Promise<CoverSet> => {
    if (!target) return { status: passed ? "UNAVAILABLE" : "DEFERRED" };
    const field = { label: target.label, kind: target.kind, required: target.required };
    return (await put(target, letter)) ? { status: "REPLACED", field } : { status: "UNAVAILABLE", field };
  };

  const steps = inner({ on: source !== undefined, handle, done: () => void (passed = true) });
  for await (const step of steps) {
    if (step.kind !== "NEEDS_HUMAN" || !source) {
      yield step;
      continue;
    }
    const say = needed && step.reason === "UNKNOWN_FIELD";
    if (say) needed = false;
    yield {
      ...step,
      // A handoff from an adapter this one delegated to already carries its own.
      setCoverLetter: step.setCoverLetter ?? set,
      ...(say ? { detail: [COVER_NEEDED_MESSAGE, step.detail].filter(Boolean).join(" ") } : {}),
    };
  }
}
