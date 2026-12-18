import { Redis } from "ioredis";

/** BullMQ blocking connections require maxRetriesPerRequest: null. */
export function createRedis(url: string, opts: { blocking?: boolean } = {}): Redis {
  return new Redis(url, { maxRetriesPerRequest: opts.blocking ? null : 3, enableReadyCheck: true });
}

export const APP_STATUS_CHANNEL = "applyos:app-status";
export const signalsStreamKey = (applicationId: string) => `applyos:run:${applicationId}:signals`;
