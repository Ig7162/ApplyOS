import { z } from "zod";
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
