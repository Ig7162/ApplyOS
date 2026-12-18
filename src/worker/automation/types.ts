/** Minimal Page surface the automation uses (Playwright's Page satisfies it structurally). */
export interface LocatorLike {
  count(): Promise<number>;
  fill(value: string): Promise<void>;
  click(): Promise<void>;
}
export interface PageLike {
  url(): string;
  goto(url: string): Promise<unknown>;
  content(): Promise<string>;
  locator(selector: string): LocatorLike;
  waitForLoadState(state?: "load" | "domcontentloaded" | "networkidle"): Promise<void>;
}

export type HumanReason = "CAPTCHA" | "LOGIN_REQUIRED" | "FINAL_REVIEW" | "UNKNOWN_FIELD";

export type StepResult =
  | { kind: "CONTINUE" }
  | { kind: "SUBMITTED" }
  /** Automation stops all input. `isResolved` is polled READ-ONLY while the human acts. */
  | { kind: "NEEDS_HUMAN"; reason: HumanReason; isResolved: (page: PageLike) => Promise<boolean> };

export interface FillerContext {
  page: PageLike;
  jobUrl: string;
  signal: AbortSignal;
  /** Only the fields the stub needs; real adapters will get a richer, redacted view. */
  profile: { fullName: string; email: string };
}

export interface FormFiller {
  matches(url: string): boolean;
  run(ctx: FillerContext): AsyncGenerator<StepResult>;
}
