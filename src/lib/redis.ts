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
export const signalsStreamKey = (applicationId: string) => `applyos:run:${applicationId}:signals`;
