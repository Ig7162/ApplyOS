import { z } from "zod";

/** Human -> worker signals, carried on a per-run Redis Stream (durable, unlike pub/sub). */
export const runSignal = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("RESUME"), attempt: z.number().int(), actor: z.enum(["USER", "SYSTEM"]), userId: z.string().uuid().optional(), at: z.string() }),
  z.object({ kind: z.literal("CANCEL"), attempt: z.number().int(), actor: z.enum(["USER", "SYSTEM"]), userId: z.string().uuid().optional(), at: z.string() }),
  /** The user approved a tailored resume while the run waits for them: put it on the form. */
  z.object({ kind: z.literal("SWAP_RESUME"), tailoredResumeId: z.string().uuid(), attempt: z.number().int(), actor: z.enum(["USER", "SYSTEM"]), userId: z.string().uuid().optional(), at: z.string() }),
]);
export type RunSignal = z.infer<typeof runSignal>;

export const SIGNAL_STREAM_MAXLEN = 100;
export const SIGNAL_STREAM_TTL_SECONDS = 2 * 60 * 60;
