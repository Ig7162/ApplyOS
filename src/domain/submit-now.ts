/** What the worker and the ready page say to each other about a "Submit" tap. Pure; labels and reasons only. */
import { z } from "zod";

/** Set on the handoff event when the worker can press Submit for this form. */
export const CAN_SUBMIT_KEY = "submitNow";
/** Set on the note the worker writes after a tap that did not end in a confirmed submission. */
export const SUBMIT_NOTE_KEY = "userSubmit";
/** Set on the handoff event (or a later note) when there is no single button to press: a NoButtonWhy, or "ok" again. */
export const SUBMIT_BUTTON_KEY = "submitButton";

export const submitNoteSchema = z.object({
  /** The signal's `at`, so the page knows which tap this answers. */
  at: z.string().max(40),
  result: z.enum(["BLOCKED", "UNCONFIRMED"]),
  reasons: z.array(z.string().max(1000)).max(20),
});
export type SubmitNote = z.infer<typeof submitNoteSchema>;
