import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Undo window between approving an email and the worker sending it. */
  OUTREACH_SEND_DELAY_MS: z.coerce.number().int().nonnegative().default(30_000),
  /** Server-only. Without it draft writing is switched off. An empty value counts as unset. */
  ANTHROPIC_API_KEY: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined),
  /** Optional. Raises Jina Reader's rate limit; reading works without it. Server-only. */
  JINA_API_KEY: z
    .string()
    .optional()
    .transform((v) => v?.trim() || undefined),
  /** Set to "false" to never send job links to Jina Reader. Users can still paste a description. */
  JOB_POSTING_FETCH: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
  /** Read here only to tell admins whether "Find startups now" can do anything; the worker enforces it. */
  STARTUP_DISCOVERY_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  /** Read here only to show "N of M today" on Jobs; the worker enforces it. */
  THEIRSTACK_DAILY_CAP: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).default(10)),
  OUTREACH_MODEL: z.string().default("claude-sonnet-5-5"),
  /** Per-user cap on generated drafts per hour (each one is a paid model call). */
  OUTREACH_GEN_PER_HOUR: z.coerce.number().int().positive().default(10),
});

export const env = envSchema.parse(process.env);
