import { z } from "zod";
import type { PostingStatus } from "@/domain/job-posting";
import { GenerationError } from "@/domain/outreach-generation";
import { OutreachTransitionError } from "@/domain/outreach-status";

export interface OutreachActionState {
  ok?: boolean;
  message?: string;
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}

/**
 * Maps expected failures to something the user can act on. Returns null for anything else so the
 * caller rethrows (unknown errors must surface, not be swallowed). Messages never include draft text.
 */
export function outreachErrorState(err: unknown): OutreachActionState | null {
  if (err instanceof z.ZodError) {
    return { fieldErrors: z.flattenError(err).fieldErrors };
  }
  if (err instanceof OutreachTransitionError) {
    switch (err.code) {
      case "NOT_FOUND":
        return { error: "That draft no longer exists." };
      case "ILLEGAL_TRANSITION":
        return { error: "That isn't available for this draft right now. The page has been refreshed." };
      case "VERSION_MISMATCH":
        return { error: "This draft changed after you opened it. Review the refreshed version, then try again." };
      case "INVALID_CONTENT":
        return { error: err.message };
    }
  }
  return null;
}

/** Same contract as outreachErrorState, for draft generation. Messages never include model output or resume text. */
export function generationErrorState(err: unknown): OutreachActionState | null {
  if (!(err instanceof GenerationError)) return null;
  switch (err.code) {
    case "NOT_CONFIGURED":
      return { error: "Draft writing isn't set up yet. Add ANTHROPIC_API_KEY to .env and restart the app." };
    case "RATE_LIMITED":
      return { error: "You've reached the hourly limit for generated drafts. Try again later." };
    case "NOT_FOUND":
      return { error: "That application no longer exists." };
    case "INCOMPLETE_PROFILE":
      return { error: "Finish your profile and resume first, then try again." };
    case "MODEL_FAILED":
    case "INVALID_OUTPUT":
      return { error: "Couldn't write a usable draft this time. Try again." };
  }
}

/** What to tell the user about the job posting after a draft is written. */
export function postingStatusMessage(status: PostingStatus): string {
  switch (status) {
    case "PASTED":
      return "Draft written using the description you pasted. Review it before approving.";
    case "FETCHED":
      return "Draft written using the job posting. Review it before approving.";
    case "UNAVAILABLE":
      return "Draft written, but the posting couldn't be read, so it only knows the company and role. Paste the description to improve it.";
    case "SKIPPED_BLOCKED_SITE":
      return "Draft written. LinkedIn and Indeed don't allow automatic reading, so paste the description to use it.";
    case "NOT_REQUESTED":
      return "Draft written. Review it before approving.";
  }
}
