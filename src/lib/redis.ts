import { Redis } from "ioredis";

/** BullMQ blocking connections require maxRetriesPerRequest: null. */
export function createRedis(url: string, opts: { blocking?: boolean } = {}): Redis {
  return new Redis(url, { maxRetriesPerRequest: opts.blocking ? null : 3, enableReadyCheck: true });
}

export const APP_STATUS_CHANNEL = "applyos:app-status";
/** Set (with a TTL) by a live worker while it drives a run; absent means no worker will act on a signal. */
export const heartbeatKey = (applicationId: string) => `applyos:run:${applicationId}:heartbeat`;
/** When the user asked to cancel this attempt (epoch ms). */
export const cancelRequestKey = (applicationId: string, attempt: number) => `applyos:run:${applicationId}:${attempt}:cancel-requested`;
/** Epoch ms of the last input the gateway forwarded from a CONTROL session. Expires by itself. */
export const controlInputKey = (applicationId: string) => `applyos:run:${applicationId}:control-input`;
export const CONTROL_INPUT_TTL_S = 60 * 60;
/** The gateway records input at most this often, so a stored time can be this stale. */
const CONTROL_INPUT_REPORT_MS = 5000;
/** True when a CONTROL session sent input in the last 10 s (or may have): inline fixes wait. */
export async function controlInputRecent(redis: { get(key: string): Promise<string | null> }, applicationId: string, now = Date.now()): Promise<boolean> {
  const at = Number(await redis.get(controlInputKey(applicationId)));
  return at > 0 && now - at < 10_000 + CONTROL_INPUT_REPORT_MS;
}
/** Where the worker leaves the answer to one FOCUS_FIELD. Only the owner's action reads it; expires by itself. */
export const focusResultKey = (applicationId: string, userId: string, at: string) => `applyos:run:${applicationId}:focus:${userId}:${at}`;
export const FOCUS_RESULT_TTL_S = 60;
export const signalsStreamKey = (applicationId: string) => `applyos:run:${applicationId}:signals`;

/** Last sign of a connected live view or an in-use question screen (domain/hold-policy.ts). Holds only a time. */
export const viewerKey = (applicationId: string) => `applyos:run:${applicationId}:viewer`;
export const VIEWER_TTL_S = 30;
export const noteViewer = (redis: { set(k: string, v: string, ex: "EX", ttl: number): Promise<unknown> }, applicationId: string) =>
  redis.set(viewerKey(applicationId), String(Date.now()), "EX", VIEWER_TTL_S);
