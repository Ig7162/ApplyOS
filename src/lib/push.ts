/**
 * Web Push sending, for the worker and the web app. Server only (no `server-only` import: the worker loads it too).
 * Sending never throws, so a push problem cannot break a run. Endpoints and keys are never logged.
 */
import webpush from "web-push";
import type { Db } from "@/db/application-transitions";
import {
  deleteSubscriptionById,
  getPushEnabled,
  listSubscriptions,
  recordPushFailure,
  recordPushSuccess,
  type StoredSubscription,
} from "@/db/push-subscriptions";
import { getOvernightSettings } from "@/db/overnight-settings";
import { getVacation } from "@/db/vacation";
import { nightOf } from "@/domain/overnight";
import { isAllowedPushEndpoint } from "@/domain/push-subscription";
import { isAppPath, type PushMessage } from "@/domain/push-messages";
import type { VapidConfig } from "./push-env";

const TTL_S = 12 * 60 * 60;
const TIMEOUT_MS = 10_000;

/** Delivers one payload. Rejects with `statusCode` when the push service refuses it. */
export type PushTransport = (subscription: Omit<StoredSubscription, "id">, payload: string, vapid: VapidConfig) => Promise<void>;

export const webPushTransport: PushTransport = async (s, payload, vapid) => {
  await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
    vapidDetails: vapid,
    TTL: TTL_S,
    timeout: TIMEOUT_MS,
  });
};

export interface PushResult {
  sent: number;
  /** Subscriptions dropped because the push service says they are gone. */
  removed: number;
  failed: number;
  /** Why nothing was attempted. */
  skipped?: "not_configured" | "disabled" | "no_devices" | "error";
}

export type SendPush = (userId: string, message: PushMessage) => Promise<PushResult>;

export interface PushDeps {
  db: Db;
  /** Null = push is not configured on this server. */
  vapid: VapidConfig | null;
  log: { warn: (data: object, message: string) => void };
  transport?: PushTransport;
  now?: () => Date;
}

export function createPushSender({ db, vapid, log, transport = webPushTransport, now = () => new Date() }: PushDeps): SendPush {
  return async (userId, message) => {
    const none = { sent: 0, removed: 0, failed: 0 };
    if (!vapid) return { ...none, skipped: "not_configured" };
    try {
      if (!(await getPushEnabled(db, userId))) return { ...none, skipped: "disabled" };
      if (!message.test && (await getVacation(db, userId, now())).on) return { ...none, skipped: "disabled" };
      if (!message.urgent) {
        const night = await getOvernightSettings(db, userId);
        if (night.enabled && nightOf(night, now()) !== null) return { ...none, skipped: "disabled" };
      }
      const subscriptions = await listSubscriptions(db, userId);
      if (subscriptions.length === 0) return { ...none, skipped: "no_devices" };
      // Rebuilt field by field: whatever else the caller's object carries is not sent.
      const payload = JSON.stringify({ title: message.title, body: message.body, url: isAppPath(message.url) ? message.url : "/review" });
      const result: PushResult = { ...none };
      await Promise.all(
        subscriptions.map(async (s) => {
          // Checked again at send time, so a row written some other way still cannot aim the request elsewhere.
          if (!isAllowedPushEndpoint(s.endpoint)) {
            await deleteSubscriptionById(db, userId, s.id);
            result.removed += 1;
            return;
          }
          try {
            await transport(s, payload, vapid);
          } catch (e) {
            // Only the status code: the error object holds the endpoint.
            const status = (e as { statusCode?: unknown }).statusCode;
            if (status === 404 || status === 410) {
              await deleteSubscriptionById(db, userId, s.id);
              result.removed += 1;
            } else {
              await recordPushFailure(db, userId, s.id);
              result.failed += 1;
              log.warn({ status: typeof status === "number" ? status : null }, "push delivery failed");
            }
            return;
          }
          result.sent += 1;
          await recordPushSuccess(db, userId, s.id, now());
        }),
      );
      return result;
    } catch (e) {
      log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "push send failed");
      return { ...none, skipped: "error" };
    }
  };
}
