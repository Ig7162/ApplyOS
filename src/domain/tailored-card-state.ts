import type { ApplicationStatus } from "@/db/schema";

/** What the tailored-resume card says and offers, given where the application stands. Pure. */

export interface CardInput {
  status: ApplicationStatus;
  failureCode: string | null;
  /** `application_tailoring.resume_used`. */
  resumeUsed: string | null;
  /** A tailored resume has been written for this application. */
  hasResume: boolean;
  /** Automatic submission pressed Submit once without a confirmed result. */
  submitAttempted: boolean;
}

export type CardState =
  /** Waiting for the user: approving swaps it onto the open form. */
  | { kind: "swap"; message: string | null }
  | { kind: "reopen"; message: string | null }
  /** `mustConfirm`: the "I checked it did not go through" box is required. */
  | { kind: "retry"; message: string | null; mustConfirm: boolean }
  | { kind: "submitted"; message: string }
  | { kind: "none"; message: string | null };

const LAST_ORIGINAL = "The last run uploaded your original resume.";

export function tailoredCardState(input: CardInput): CardState {
  const { status, failureCode, resumeUsed, hasResume } = input;
  const original = resumeUsed === "ORIGINAL";
  if (status === "SUBMITTED") {
    if (resumeUsed === "TAILORED" || resumeUsed === "SWAPPED") return { kind: "submitted", message: "Submitted with your tailored resume." };
    if (original || (resumeUsed === null && hasResume)) return { kind: "submitted", message: "Already submitted with your original resume." };
    return resumeUsed === null ? { kind: "none", message: null } : { kind: "submitted", message: "Already submitted." };
  }
  if (status === "AWAITING_HUMAN") {
    const onForm = ["TAILORED", "SWAPPED", "SWAPPING", "SWAP_WAITING"].includes(resumeUsed ?? "");
    if (onForm) return { kind: "swap", message: null };
    return { kind: "swap", message: `${original ? "This run uploaded your original resume. " : ""}Approve to swap it onto the open form.` };
  }
  if (status === "FAILED") {
    const message = original ? LAST_ORIGINAL : null;
    if (failureCode === "PREPARED" && !input.submitAttempted) return { kind: "reopen", message };
    return { kind: "retry", message, mustConfirm: failureCode === "SUBMIT_UNKNOWN" || input.submitAttempted };
  }
  if (status === "RUNNING") return { kind: "none", message: "A run is filling the form. If it pauses for you, you can swap the resume then." };
  return { kind: "none", message: hasResume ? "Approve before the run starts and it uploads this version." : null };
}

/* -------------------------------------------------------------------------- */
/* Where the writing stands                                                    */
/* -------------------------------------------------------------------------- */

export const TAILOR_STAGES = ["QUEUED", "READING", "WRITING", "CHECKING"] as const;
export type TailorStage = (typeof TAILOR_STAGES)[number];

export const STAGE_LABELS: Record<TailorStage, string> = { QUEUED: "Queued", READING: "Reading the job", WRITING: "Writing", CHECKING: "Checking" };

/** A stage that has not moved for this long is not going to: the worker is down or lost the job. */
export const TAILOR_STALE_MS = 2 * 60_000;

/** `application_tailoring.generation` while a job is pending: the stage and when it was asked for, e.g. "WRITING:1766500000000". */
export const stageValue = (stage: TailorStage, startedMs: number): string => `${stage}:${startedMs}`;

export type Generation =
  | { kind: "idle" }
  | { kind: "working"; stage: TailorStage; startedMs: number | null }
  | { kind: "failed"; code: string };

/** `updatedMs` is when the stored value last changed. `AUTO_*` notes belong to a run, not to writing. */
export function readGeneration(value: string | null, updatedMs: number, nowMs: number): Generation {
  if (!value || value.startsWith("AUTO_")) return { kind: "idle" };
  const [head = "", started] = value.split(":");
  if (!(TAILOR_STAGES as readonly string[]).includes(head)) return { kind: "failed", code: value };
  if (nowMs - updatedMs > TAILOR_STALE_MS) return { kind: "failed", code: "STALLED" };
  return { kind: "working", stage: head as TailorStage, startedMs: started ? Number(started) : null };
}

const FAILURE_MESSAGES: Record<string, string> = {
  NO_PROFILE: "Your profile could not be read.",
  NO_EXPERIENCE: "Add bullets to your work experience or projects on your profile first.",
  NOT_CONFIGURED: "No AI provider is set up.",
  NO_POSTING: "The job description could not be read. Paste it below and try again.",
  INVALID_OUTPUT: "The AI's answer could not be used.",
  TIMEOUT: "Writing took too long.",
  STALLED: "Writing stopped responding. Check that the worker is running.",
  QUEUE_DOWN: "The request could not be queued.",
  AI_RATE_LIMITED: "The free AI limit is used up for the moment. Try again in a minute.",
  AI_TIMEOUT: "The AI service did not answer in time.",
  AI_CAP: "You have reached today's AI limit.",
};

export const tailorFailureMessage = (code: string): string =>
  FAILURE_MESSAGES[code] ?? (code.startsWith("AI_") ? "The AI service could not be reached." : "Writing the resume failed.");

/** Said wherever a draft has, or would have, no posting to aim at. */
export const NO_JOB_DESCRIPTION = "No job description yet — paste it for better tailoring";

/** The card's one state. Exactly one primary action belongs to each. */
export type TailorPhase = "not_started" | "writing" | "failed" | "ready" | "approved" | "swapped" | "original" | "submitted";

export function tailorPhase(input: {
  generation: Generation;
  draft: "DRAFT" | "APPROVED" | "REJECTED" | null;
  card: CardState["kind"];
  resumeUsed: string | null;
}): TailorPhase {
  const { generation, draft, card, resumeUsed } = input;
  if (card === "submitted") return "submitted";
  if (generation.kind === "working") return "writing";
  if (draft === null) return generation.kind === "failed" ? "failed" : "not_started";
  if (draft === "DRAFT") return "ready";
  if (draft === "REJECTED") return "original";
  return card === "swap" && (resumeUsed === "SWAPPED" || resumeUsed === "TAILORED") ? "swapped" : "approved";
}

export const PHASE_LABELS: Record<TailorPhase, string> = {
  not_started: "Not started",
  writing: "Writing",
  failed: "Failed",
  ready: "Ready to review",
  approved: "Approved",
  swapped: "On the form",
  original: "Using your original",
  submitted: "Submitted",
};

/** What pressing Approve will do, in the user's words. */
export function approveEffect(card: CardState["kind"], status: ApplicationStatus): string {
  if (card === "swap") return "Approving swaps this resume onto the open form.";
  if (card === "reopen") return "Approving keeps it for this application. It is used when you reopen.";
  if (card === "retry") return "Approving keeps it for this application. It is used when you retry.";
  if (status === "RUNNING") return "Approving saves it. If the run pauses for you, you can swap it onto the form then.";
  return "Approving means it is used on the next run.";
}

/** The one sentence under the card's title: where this resume stands and what is uploaded. */
export function stateLine(input: {
  phase: TailorPhase;
  card: CardState;
  status: ApplicationStatus;
  resumeUsed: string | null;
  autoUsed: boolean;
  /** Why an automatic run used the normal resume. */
  fallback: string | null;
}): string {
  const { phase, card, status, resumeUsed, autoUsed, fallback } = input;
  const onForm = resumeUsed === "TAILORED" || resumeUsed === "SWAPPED";
  const waiting = status === "AWAITING_HUMAN";
  switch (phase) {
    case "submitted":
      return card.message ?? "Submitted.";
    case "writing":
      return "Writing a draft for this job.";
    case "failed":
      return "No draft was written. Your original resume is used.";
    case "not_started":
      if (fallback) return `The run used your original resume (${fallback}).`;
      return "Rewrites your own bullets for this job. Nothing is invented, and nothing is uploaded until you approve it.";
    case "ready":
      if (waiting && onForm) return "Your changes are not on the form, which still has the version you approved earlier.";
      return "Not approved yet: your original resume is used until you approve this.";
    case "original":
      return waiting && onForm
        ? "The tailored resume is already on this form. Attach your original there if you want it instead."
        : "Your original resume will be used.";
    case "swapped":
      return autoUsed ? "On the form. It was tailored automatically and you have not reviewed it." : "This resume is on the form.";
    case "approved":
      if (resumeUsed === "SWAPPING") return waiting ? "Uploading to the form…" : "Couldn't swap the resume. Download it and upload it yourself.";
      if (resumeUsed === "SWAP_WAITING") return "The run has not reached the resume field yet. It will attach this version; check it before you submit.";
      if (resumeUsed === "SWAP_FAILED") return "Couldn't swap the resume. Download it and upload it yourself.";
      if (autoUsed) return "Tailored and used automatically. You have not reviewed it.";
      if (card.kind === "swap") return "Approved, but the form still has your original.";
      if (card.kind === "reopen") return "Approved. It is used when you reopen.";
      if (card.kind === "retry") return "Approved. It is used when you retry.";
      return "Approved. The next run uploads it.";
  }
}
