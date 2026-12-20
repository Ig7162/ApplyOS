import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /** Undo window between approving an email and the worker sending it. */
  OUTREACH_SEND_DELAY_MS: z.coerce.number().int().nonnegative().default(30_000),
});

export const env = envSchema.parse(process.env);
