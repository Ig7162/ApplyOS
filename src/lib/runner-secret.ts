import { createHmac } from "node:crypto";

/** Per-runner secret. Derived (not stored) so worker and gateway agree and a runner only ever knows its own. */
export function deriveRunnerSecret(key: string, applicationId: string, attempt: number): string {
  if (key.length < 32) throw new Error("RUNNER_SECRET_KEY must be at least 32 characters");
  return createHmac("sha256", key).update(`${applicationId}:${attempt}`).digest("hex");
}

export function runnerHostName(applicationId: string): string {
  return `applyos-run-${applicationId}`;
}

export const RUNNER_WEBSOCKIFY_PORT = 6080;
export const RUNNER_CDP_GUARD_PORT = 9223;
