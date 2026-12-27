import { z } from "zod";

/** Human -> worker signals, carried on a per-run Redis Stream (durable, unlike pub/sub). */
export const runSignal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("RESUME"), attempt: z.number().int(), actor: z.enum(["USER", "SYSTEM"]), userId: z.string().uuid().optional(), at: z.string() }),
  z.object({ kind: z.literal("CANCEL"), attempt: z.number().int(), actor: z.enum(["USER", "SYSTEM"]), userId: z.string().uuid().optional(), at: z.string() }),
  /** The user approved a Workday account on this tenant ("Create it for me"), or signing in with the saved one. */
  z.object({ kind: z.literal("CREATE_ACCOUNT"), tenantHost: z.string().max(255), attempt: z.number().int(), actor: z.literal("USER"), userId: z.string().uuid(), at: z.string() }),
  z.object({ kind: z.literal("USE_SAVED_ACCOUNT"), tenantHost: z.string().max(255), attempt: z.number().int(), actor: z.literal("USER"), userId: z.string().uuid(), at: z.string() }),
  /** The user tapped "Submit" on the ready page: re-read the form and press Submit once (worker/processors/submit-now.ts). */
  z.object({ kind: z.literal("SUBMIT_NOW"), attempt: z.number().int(), actor: z.literal("USER"), userId: z.string().uuid(), at: z.string() }),
  /** The user answered one "Needs you" field: fill it (domain/inline-fix.ts). `resume`: go on once nothing is left (the deck). */
  z.object({ kind: z.literal("FILL_FIELD"), label: z.string().min(1).max(200), fieldKind: z.string().max(40), values: z.array(z.string().min(1).max(2000)).min(1).max(20), attempt: z.number().int(), actor: z.literal("USER"), userId: z.string().uuid(), at: z.string(), resume: z.boolean().optional() }),
  /** The user stepped to a "Needs you" field: scroll it into view and say where it is (processors/field-focus.ts). Reads only. */
  z.object({ kind: z.literal("FOCUS_FIELD"), label: z.string().min(1).max(200), attempt: z.number().int(), actor: z.literal("USER"), userId: z.string().uuid(), at: z.string().max(40) }),
  /** The user approved a cover letter while the run waits for them: put it in the cover letter field. */
  z.object({ kind: z.literal("SET_COVER_LETTER"), coverLetterId: z.string().uuid(), version: z.number().int().nonnegative(), attempt: z.number().int(), actor: z.literal("USER"), userId: z.string().uuid(), at: z.string() }),
  /** The user approved a tailored resume while the run waits for them: put it on the form. */
  z.object({ kind: z.literal("SWAP_RESUME"), tailoredResumeId: z.string().uuid(), attempt: z.number().int(), actor: z.enum(["USER", "SYSTEM"]), userId: z.string().uuid().optional(), at: z.string() }),
]);
export type RunSignal = z.infer<typeof runSignal>;

export const SIGNAL_STREAM_MAXLEN = 100;
export const SIGNAL_STREAM_TTL_SECONDS = 2 * 60 * 60;
