import { z } from "zod";

const bool = z.enum(["true", "false"]).default("false").transform((v) => v === "true");

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  RUNNER_IMAGE: z.string().default("applyos-runner:dev"),
  RUNNER_NETWORK: z.string().default("applyos_runners"),
  RUNNER_SECRET_KEY: z.string().min(32),
  RUNNER_SECCOMP_PATH: z.string().default("docker/browser-runner/seccomp-chromium.json"),
  RUNNER_CHROMIUM_NO_SANDBOX: bool,
  MAX_RUNNERS: z.coerce.number().int().positive().default(2),
  RUN_TIMEOUT_MS: z.coerce.number().int().positive().default(15 * 60_000),
  HUMAN_WAIT_TIMEOUT_MS: z.coerce.number().int().positive().default(30 * 60_000),
  RUNNER_MAX_LIFETIME_MS: z.coerce.number().int().positive().default(60 * 60_000),
  WORKER_HOST_ID: z.string().default("local"),
});

export type WorkerEnv = z.infer<typeof schema>;

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const env = schema.parse(source);
  if (env.NODE_ENV === "production" && env.RUNNER_CHROMIUM_NO_SANDBOX) {
    throw new Error("RUNNER_CHROMIUM_NO_SANDBOX is not allowed in production");
  }
  return env;
}
