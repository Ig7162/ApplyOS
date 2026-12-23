import type { FileUpload, FillerContext, PageLike, ResumeSwap, StepResult } from "./types";

/**
 * The one thing automation may do while a human has the page: put an approved tailored resume where this run already
 * uploaded (or tried to upload) the resume, at the user's request. It goes through the adapter's own guarded actor
 * (setInputFiles only): no click, no key press, no other field.
 */

export interface ResumeTarget {
  /** The label of the resume field, for the review report. */
  label: string;
  /** The file input itself. */
  inputSelector: string;
  /** READ-ONLY: is that same resume field, with its input, still on the page? */
  present(): Promise<boolean>;
  /** setInputFiles through the adapter's guarded actor. */
  upload(file: FileUpload): Promise<void>;
}

export interface ResumeSlot {
  /** The run found its resume field. */
  use(target: ResumeTarget): void;
  /** The resume stage is over: with no target there is nowhere to put a resume. */
  done(): void;
}

/** In-page, read-only: what a file input holds. Self-contained. */
export function readHeldFile(arg: { selector: string }): { size: number } | null {
  const el = document.querySelector(arg.selector);
  const file = el instanceof HTMLInputElement && el.type === "file" ? el.files?.[0] : undefined;
  return file ? { size: file.size } : null;
}

const POLLS = 10;
const POLL_MS = 500;

async function replaceAt(page: PageLike, target: ResumeTarget, file: FileUpload, sleep: (ms: number) => Promise<void>): Promise<ResumeSwap> {
  const unavailable: ResumeSwap = { status: "UNAVAILABLE", label: target.label };
  try {
    // Gone (Greenhouse removes the input after an upload) or another page: nothing is touched.
    if (!(await target.present())) return unavailable;
    await target.upload(file);
    // The old and new files share a name, so the name proves nothing: the input must hold a file of the new size.
    for (let i = 0; i < POLLS; i++) {
      const held = await page.evaluate(readHeldFile, { selector: target.inputSelector });
      if (held?.size === file.buffer.length) return { status: "REPLACED", label: target.label };
      await sleep(POLL_MS);
    }
    return unavailable;
  } catch {
    // Never the error itself: it can quote the page or the file.
    return unavailable;
  }
}

/** Runs an adapter and hands every human handoff the resume replacement for this run. */
export async function* withResumeSwap(
  ctx: FillerContext,
  sleep: (ms: number) => Promise<void>,
  inner: (slot: ResumeSlot) => AsyncGenerator<StepResult>,
): AsyncGenerator<StepResult> {
  let target: ResumeTarget | undefined;
  let passed = false;
  const replaceResume = async (file: FileUpload): Promise<ResumeSwap> => {
    if (target) {
      const result = await replaceAt(ctx.page, target, file, sleep);
      if (result.status === "REPLACED") ctx.profile.resume = file;
      return result;
    }
    if (passed) return { status: "UNAVAILABLE" };
    // Not at the resume field yet: the run uploads this one when it gets there.
    ctx.profile.resume = file;
    return { status: "DEFERRED" };
  };
  const steps = inner({ use: (t) => void (target = t), done: () => void (passed = true) });
  for await (const step of steps) {
    // A handoff from an adapter this one delegated to already carries its own.
    yield step.kind === "NEEDS_HUMAN" && !step.replaceResume ? { ...step, replaceResume } : step;
  }
}
