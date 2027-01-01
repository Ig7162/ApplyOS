import type { StepProof, UserEdits } from "./proof";
import type { CandidateAnswers } from "@/domain/candidate-answers";
import type { EeoAnswers } from "@/domain/eeo-mapping";
import type { FieldFocusOutcome } from "@/domain/field-focus";
import type { ListBehavior } from "@/domain/form-copy-lists";
import type { CorrectionVerdict } from "@/domain/corrections";
import type { RecheckField } from "@/domain/fill-recheck";
import type { FillReportEntry } from "@/domain/fill-report";
import type { LearnedAnswer, LearnedHit, LearnedQuestion } from "@/domain/learned-answers";
import type { MailSecret, MailWant } from "@/domain/verification-mail";
import type { SiteAccountSystem } from "@/domain/site-account";
import type { PendingWorkdayChoice, WorkdayAccountStatus, WorkdayChoice } from "@/domain/workday-account";
import type { AiSession } from "../ai/session";
import type { Eyes } from "./eyes/eyes";
import type { FailedForms } from "./form-copy-failed";

/** A file held in memory, handed to the browser as a payload (no path needs to exist inside the runner). */
export interface FileUpload {
  name: string;
  mimeType: string;
  buffer: Buffer;
  /** Resumes only: which stored file this is, for the review ("Tailored for Acme"). The run takes it off before the file is handed to a page. */
  resume?: { key: string; tailored: boolean } | undefined;
}

/** Minimal Page surface the automation uses (Playwright's Page satisfies it structurally; index.ts checks it with `satisfies`). */
export interface LocatorLike {
  count(): Promise<number>;
  fill(value: string): Promise<void>;
  click(options?: { timeout?: number }): Promise<void>;
  press(key: string): Promise<void>;
  pressSequentially(text: string, options?: { delay?: number }): Promise<void>;
  inputValue(): Promise<string>;
  isChecked(): Promise<boolean>;
  selectOption(value: string): Promise<unknown>;
  check(): Promise<void>;
  setInputFiles(files: FileUpload): Promise<void>;
  nth(index: number): LocatorLike;
  allTextContents(): Promise<string[]>;
  getAttribute(name: string): Promise<string | null>;
  /** Sub-locator scoped to this locator's element(s) (CSS or `xpath=`). */
  locator(selector: string): LocatorLike;
}
export interface PageLike {
  url(): string;
  /** The page's frames, main one included. Optional: only counted for diagnostics. */
  frames?(): readonly unknown[];
  goto(url: string, options?: { waitUntil?: "domcontentloaded"; timeout?: number }): Promise<unknown>;
  content(): Promise<string>;
  locator(selector: string): LocatorLike;
  waitForLoadState(state?: "load" | "domcontentloaded" | "networkidle"): Promise<void>;
  /** Evidence for automatic submission. Optional: without it nothing is submitted automatically. */
  screenshot?(options: { type: "jpeg" | "png"; quality?: number; fullPage: boolean; scale?: "css"; caret?: "initial"; clip?: { x: number; y: number; width: number; height: number } }): Promise<Buffer>;
  /** Runs `fn(arg)` inside the page. `fn` must be self-contained and `arg`/result plain serializable data. */
  evaluate<A, R>(fn: (arg: A) => R, arg: A): Promise<R>;
}

export type HumanReason = "CAPTCHA" | "LOGIN_REQUIRED" | "FINAL_REVIEW" | "UNKNOWN_FIELD" | "WORKDAY_ACCOUNT";

export type StepResult =
  | { kind: "CONTINUE" }
  | { kind: "SUBMITTED" }
  /** Automation stops all input. `isResolved` is polled READ-ONLY while the human acts. */
  | {
      kind: "NEEDS_HUMAN";
      /** Why automation could not go on at all, for the event's metadata. */
      code?: "NO_FORM" | "STUCK_FIRST_PAGE" | "SITE_BLOCKED" | "PRIVACY_NOTICE";
      reason: HumanReason;
      isResolved: (page: PageLike) => Promise<boolean>;
      detail?: string;
      /** User-triggered only (see resume-swap.ts). Absent = this filler cannot swap the resume. */
      replaceResume?: (file: FileUpload) => Promise<ResumeSwap>;
      /** User-triggered only (see cover-letter.ts): put the approved letter in this run's cover letter field. */
      setCoverLetter?: (letter: CoverPayload) => Promise<CoverSet>;
      /** User-triggered only (see field-fix.ts): fill the one field they answered. True = it holds the value. */
      fillField?: (request: FieldFixRequest) => Promise<boolean>;
      /** User-triggered only (see field-focus.ts): scroll one field into view and say where it is. Never writes. */
      focusField?: (label: string) => Promise<FieldFocusOutcome>;
      /** FINAL_REVIEW only: what automatic submission needs (auto-submit.ts). Absent = only the human can submit. */
      submit?: SubmitTarget;
      /** FINAL_REVIEW only: the proof check (proof.ts). Absent = not checked, so never "Ready". */
      proof?: StepProof;
      /** WORKDAY_ACCOUNT only: the tenant the card is about, and where the user's answer goes. */
      workday?: { tenantHost: string; choose(choice: WorkdayChoice): void };
      /** LOGIN_REQUIRED where ApplyOS may make or use an account on another job site: the card is about this host. */
      account?: { host: string; system: SiteAccountSystem; choose(choice: WorkdayChoice): void };
      /**
       * The site emailed a code or link: with the verification inbox the worker looks for it while it waits, and hands
       * it over with `give` before resuming. Memory only: never log it.
       */
      mail?: {
        want: MailWant;
        pageUrl: string;
        requestedAt?: number | undefined;
        /** Look back for an account's verification link from this time; `nothing` ends the wait when there is none. */
        since?: number | undefined;
        nothing?(): void;
        give(secret: MailSecret): void;
      };
    };

/**
 * The user's own Workday accounts (db/workday-accounts.ts). The password is only ever given to workday-auth.ts: never
 * log it, report it or send it anywhere else.
 */
export interface WorkdayVault {
  /** For the user's messages. */
  company?: string;
  /** The answer the user gave on a prepared application's card, for this run; consumed by the read. */
  takeChoice?(tenantHost: string): Promise<PendingWorkdayChoice | null>;
  /** The user's "create accounts without asking" switch, read at the wall. Absent = off. */
  autoCreate?(): Promise<boolean>;
  find(tenantHost: string): Promise<{ status: WorkdayAccountStatus; createdAt?: Date } | null>;
  credentials(tenantHost: string): Promise<WorkdayCredentials | null>;
  /** Generates a password and stores the account as PENDING_VERIFICATION. Null when one already exists. */
  create(tenantHost: string): Promise<WorkdayCredentials | null>;
  setStatus(tenantHost: string, status: WorkdayAccountStatus): Promise<void>;
}

/**
 * The user's accounts on other job sites (db/site-accounts.ts). The password is only ever given to site/site-auth.ts.
 */
export interface SiteAccounts {
  company: string;
  /** Typed into a new account, or into a site's email step. */
  email: string;
  takeChoice?(host: string): Promise<PendingWorkdayChoice | null>;
  find(host: string): Promise<{ status: WorkdayAccountStatus } | null>;
  credentials(host: string): Promise<WorkdayCredentials | null>;
  /** Stores the account as PENDING_VERIFICATION, its password at most `maxLength` long (0 = no limit). Null when one exists. */
  create(host: string, system: SiteAccountSystem, maxLength: number): Promise<WorkdayCredentials | null>;
  setStatus(host: string, status: WorkdayAccountStatus): Promise<void>;
}

export interface WorkdayCredentials {
  email: string;
  password: string;
}

/** One field the user answered in the review panel. `label` is the report label. Values are never logged. */
export interface FieldFixRequest {
  label: string;
  kind: string;
  values: string[];
  /** The field already holds an answer that must be replaced, not added to. */
  replace?: boolean;
  /** A lone consent box the user agreed to for this form (ask-flow.ts): the box's whole wording must match. */
  consent?: string;
}

/** The adapter whose form is ready, and its own READ-ONLY look at it (required/filled and current values). */
export interface SubmitTarget {
  ats: "greenhouse" | "ashby" | "lever" | "generic";
  recheck(page: PageLike): Promise<RecheckField[]>;
}

/** An approved cover letter, as text and as a PDF. Personal data: never log it. */
export interface CoverPayload {
  text: string;
  file: FileUpload;
  /** Approved by "use automatically": nobody has read it. */
  aiUnread: boolean;
}

/** MISSING: required and nothing approved. SKIP: leave it. `declined`: the user chose to use none. */
export type CoverLetterAnswer = { kind: "USE"; letter: CoverPayload } | { kind: "MISSING" | "SKIP"; declined?: boolean };

export interface CoverLetterSource {
  /** What to do about an empty cover letter field. Never throws, except for an abort. */
  forField(field: { required: boolean }): Promise<CoverLetterAnswer>;
  /** Whether the letter handed out went onto the form. */
  used(ok: boolean): Promise<void>;
}

export interface CoverSet {
  status: "REPLACED" | "DEFERRED" | "UNAVAILABLE";
  field?: { label: string; kind: "file" | "textarea"; required: boolean };
}

/** REPLACED: on the form. DEFERRED: the run has not reached the resume field and will upload it. UNAVAILABLE: by hand. */
export interface ResumeSwap {
  status: "REPLACED" | "DEFERRED" | "UNAVAILABLE";
  /** The resume that was on the form was removed and nothing took its place. */
  emptied?: boolean;
  /** The resume field's label, when the run has one. */
  label?: string;
}

/**
 * Structured, PII-free event sink: codes, counts, and page content (field labels, option texts) only; never values
 * typed or selected, and never profile data.
 */
export type AutomationLog = (event: string, data?: Record<string, string | number | boolean | readonly string[]>) => void;

export interface FailedField {
  selector: string;
  label: string;
  kind: string;
  /** The filler's outcome code; only failures are kept. */
  outcome: string;
  required?: boolean | undefined;
  /** A saved job's or school's own field: its structure is never kept. */
  entry?: boolean | undefined;
  widget?: string | undefined;
  /** Why the page refused it (action-cause.ts). */
  cause?: string | undefined;
  /** How its list behaved, already without the user's words. */
  list?: ListBehavior | undefined;
}

export interface FillerContext {
  /** What the user has changed since the run wrote it, so the proof check never argues with or overwrites them. */
  userEdits?: (() => UserEdits) | undefined;
  /** A picture of the page as it is, self-ID covered (proof-picture.ts). Personal data; null when not allowed. */
  proofShot?: ((page: PageLike, cover: readonly string[]) => Promise<Buffer | null>) | undefined;
  /** New tabs and popups (tabs.ts). Absent = window.open is followed in the same tab. */
  tabs?: import("./tabs").Tabs;
  page: PageLike;
  jobUrl: string;
  signal: AbortSignal;
  /** The Greenhouse board already known for this job (public shared lists), used when its page does not show one. */
  boardHint?: { board: string; eu: boolean };
  /** Redacted view of the candidate. Never log any of it. */
  profile: {
    fullName: string;
    email: string;
    answers: CandidateAnswers;
    resume: FileUpload | null;
    /** Set once a filler reaches a resume field: a resume tailored after that would not be on the form. */
    resumeReached?: boolean;
  };
  /**
   * Decrypted voluntary self-ID answers, present ONLY when the user consented and the answers could be read. Sensitive:
   * never log it or anything derived from it, and never put it in an error message. Null/absent = leave EEO fields blank.
   */
  eeo?: EeoAnswers | null;
  /** The user's time zone, for the date beside a signature. */
  timeZone?: string;
  /** The user's past answers (learned-answers.ts), used when the rules have none. Never logged or sent to the AI. */
  learned?: {
    answers: readonly LearnedAnswer[];
    used(id: string): void;
    /** Reads them again: the user may have answered "Questions coming up" since the run started. Never throws. */
    reload?(): Promise<readonly LearnedAnswer[]>;
  };
  /**
   * "This is wrong" (domain/corrections.ts): what the user said to do with this question. Comes BEFORE the rules, the
   * intent classifier, the equivalence picker, past answers, replay and the model. New fillers must call it. Ids of its
   * answers start with "correction:".
   */
  corrected?: (question: LearnedQuestion & { multi?: boolean | undefined; maxLength?: number | undefined }) => CorrectionVerdict | null;
  /** normalizeLabel()s of the questions this site is expected to leave to the user (question-forecast.ts). Never throws. */
  upcoming?: () => Promise<readonly string[]>;
  /**
   * The answer this same application held when it was parked. Comes BEFORE the rules; choices are already matched to the
   * question's current options. Ids start with "prepared:" and are not learned-answer ids.
   */
  prepared?: (question: LearnedQuestion & { multi?: boolean | undefined; maxLength?: number | undefined }) => LearnedHit | null;
  log?: AutomationLog;
  /**
   * Called with the job description once it has been read (used to tailor the resume). Fillers MUST await it: with
   * automatic tailoring it replaces `profile.resume` before the upload. It never throws.
   */
  onDescription?: (text: string) => void | Promise<void>;
  /** Absent = cover letters are off: such a field is treated like any other. */
  coverLetter?: CoverLetterSource;
  /** Records one field for the review screen. Build entries with `reportEntry` (it sanitizes values). Never log them. */
  report?: (entry: FillReportEntry) => void;
  /** Keeps the page structure (no values) of a field that could not be filled (failure-snapshot.ts). Never throws. */
  snapshot?: (field: FailedField) => Promise<void>;
  /** A form page as first read, before anything is written on it (form-copy-failed.ts). Never throws. */
  formSeen?: FailedForms["seen"];
  /** Looks at the page as a picture (eyes/eyes.ts). Absent = the DOM is all there is. */
  eyes?: Eyes;
  /** The AI step for fields the rules cannot answer. Absent = no AI (no provider configured). */
  ai?: AiSession;
  /** The user switched automatic submission on: the agent loop then also asks the model how sure it is. */
  autoSubmit?: boolean;
  /** A line for the run timeline (a page name or what the agent did; never a value). */
  note?: (label: string) => void;
  /** The user's verification inbox is connected and on (processors/mail-verification.ts). */
  mailbox?: boolean;
  /** Absent = no vault key: Workday sign-in walls are the user's. */
  workday?: WorkdayVault;
  /** Absent = no vault key: other sites' sign-in walls are the user's. */
  accounts?: SiteAccounts;
}

export interface FormFiller {
  matches(url: string): boolean;
  run(ctx: FillerContext): AsyncGenerator<StepResult>;
  /** READ-ONLY look at the form while a human works on it: enumerate, never tag or act. Absent = no rechecks. */
  recheck?(page: PageLike, jobUrl: string): Promise<RecheckField[]>;
}
