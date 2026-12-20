import type { CandidateAnswers } from "@/domain/candidate-answers";

/** A file held in memory, handed to the browser as a payload (no path needs to exist inside the runner). */
export interface FileUpload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** Minimal Page surface the automation uses (Playwright's Page satisfies it structurally; index.ts checks it with `satisfies`). */
export interface LocatorLike {
  count(): Promise<number>;
  fill(value: string): Promise<void>;
  click(): Promise<void>;
  inputValue(): Promise<string>;
  isChecked(): Promise<boolean>;
  selectOption(value: string): Promise<unknown>;
  check(): Promise<void>;
  setInputFiles(files: FileUpload): Promise<void>;
  nth(index: number): LocatorLike;
  allTextContents(): Promise<string[]>;
}
export interface PageLike {
  url(): string;
  goto(url: string): Promise<unknown>;
  content(): Promise<string>;
  locator(selector: string): LocatorLike;
  waitForLoadState(state?: "load" | "domcontentloaded" | "networkidle"): Promise<void>;
  /** Runs `fn(arg)` inside the page. `fn` must be self-contained and `arg`/result plain serializable data. */
  evaluate<A, R>(fn: (arg: A) => R, arg: A): Promise<R>;
}

export type HumanReason = "CAPTCHA" | "LOGIN_REQUIRED" | "FINAL_REVIEW" | "UNKNOWN_FIELD";

export type StepResult =
  | { kind: "CONTINUE" }
  | { kind: "SUBMITTED" }
  /** Automation stops all input. `isResolved` is polled READ-ONLY while the human acts. */
  | { kind: "NEEDS_HUMAN"; reason: HumanReason; isResolved: (page: PageLike) => Promise<boolean> };

/** Structured, PII-free event sink: codes and counts only, never field labels or values. */
export type AutomationLog = (event: string, data?: Record<string, string | number | boolean>) => void;

export interface FillerContext {
  page: PageLike;
  jobUrl: string;
  signal: AbortSignal;
  /** Redacted view of the candidate. Never log any of it. */
  profile: {
    fullName: string;
    email: string;
    answers: CandidateAnswers;
    resume: FileUpload | null;
  };
  log?: AutomationLog;
}

export interface FormFiller {
  matches(url: string): boolean;
  run(ctx: FillerContext): AsyncGenerator<StepResult>;
}
