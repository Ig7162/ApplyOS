import { writeFileSync } from "node:fs";

/** Read by the compose healthchecks: a fresh file means the process's event loop is alive. */
export const WORKER_HEARTBEAT_FILE = "/tmp/applyos-worker.heartbeat";
export const OPS_HEARTBEAT_FILE = "/tmp/applyos-ops.heartbeat";

/** Calls `beat` now and every `everyMs`; failures are reported, never thrown. Returns a stop function. */
export function startHeartbeat(beat: () => Promise<void>, everyMs: number, onError: (e: unknown) => void): () => void {
  const tick = () => void beat().catch(onError);
  tick();
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

export function touchFile(path: string): void {
  writeFileSync(path, String(Date.now()));
}
