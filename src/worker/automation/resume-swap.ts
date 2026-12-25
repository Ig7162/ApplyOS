import { installDom, type DomWindow } from "./generic/dom";
import { RESUME_REMOVE_SELECTOR, ResumeSwapActor, type ActorConfig } from "./greenhouse/actions";
import type { FileUpload, FillerContext, PageLike, ResumeSwap, StepResult } from "./types";
import { steadyRead } from "./steady-read";

/**
 * The one thing automation may do while a human has the page: put an approved tailored resume where this run already
 * uploaded (or tried to upload) the resume, at the user's request. It goes through the adapter's own guarded actor
 * (setInputFiles only): no key press, no other field. The one click, approved by the user for resume swaps only, is
 * Greenhouse's "Remove file" on the resume group (ResumeSwapActor), when the upload removed the file input.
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
  /** Greenhouse resume group only: the input can be brought back by removing the uploaded file. */
  restore?: ActorConfig;
  /** The `.file-upload` group that shows the file name once the input is gone. */
  group?: string;
}

export interface ResumeSlot {
  /** The run found its resume field. */
  use(target: ResumeTarget): void;
  /** The resume stage is over: with no target there is nowhere to put a resume. */
  done(): void;
}

/** In-page, read-only: what a file input holds. Self-contained. */
export function readHeldFile(arg: { selector: string }): { size: number } | null {
  const dom = (window as DomWindow).__applyosDom;
  const el = dom ? dom.first(arg.selector) : document.querySelector(arg.selector);
  const file = el instanceof HTMLInputElement && el.type === "file" ? el.files?.[0] : undefined;
  return file ? { size: file.size } : null;
}

/** In-page, read-only: the file name a `.file-upload` group shows. Self-contained. */
export function readShownFileName(arg: { group: string }): string | null {
  return document.querySelector(`${arg.group} .file-upload__filename p`)?.textContent?.trim() ?? null;
}

const POLLS = 10;
const POLL_MS = 500;

async function replaceAt(page: PageLike, target: ResumeTarget, file: FileUpload, sleep: (ms: number) => Promise<void>): Promise<ResumeSwap> {
  let unavailable: ResumeSwap = { status: "UNAVAILABLE", label: target.label };
  try {
    if (!(await target.present())) {
      // Greenhouse removes the input after an upload. With no remove button (or on another page) nothing is touched.
      if (!target.restore || (await page.locator(RESUME_REMOVE_SELECTOR).count()) === 0) return unavailable;
      try {
        await new ResumeSwapActor(page, target.restore).removeUploadedResume();
      } catch (e) {
        // A click that went through and then failed still took the file off.
        if ((await page.locator(RESUME_REMOVE_SELECTOR).count()) === 0) return { ...unavailable, emptied: true };
        throw e;
      }
      unavailable = { ...unavailable, emptied: true };
      if (!(await target.present())) return unavailable;
    }
    await target.upload(file);
    // The old and new files share a name, so while the input is there it must hold a file of the new size. Once it is
    // gone again, the old file was removed (or never attached), so the name the group shows is the new upload.
    for (let i = 0; i < POLLS; i++) {
      await page.evaluate(installDom, undefined);
      const held = await steadyRead(page, async () => {
        await page.evaluate(installDom, undefined);
        return page.evaluate(readHeldFile, { selector: target.inputSelector });
      });
      if (held?.size === file.buffer.length) return { status: "REPLACED", label: target.label };
      if (!held && target.group && (await steadyRead(page, () => page.evaluate(readShownFileName, { group: target.group! }))) === file.name) {
        return { status: "REPLACED", label: target.label };
      }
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
  const steps = inner({
    use: (t) => {
      target = t;
      ctx.profile.resumeReached = true;
    },
    done: () => void (passed = true),
  });
  for await (const step of steps) {
    // A handoff from an adapter this one delegated to already carries its own.
    yield step.kind === "NEEDS_HUMAN" && !step.replaceResume ? { ...step, replaceResume } : step;
  }
}
