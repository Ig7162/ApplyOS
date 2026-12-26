/**
 * The weekly "answer them once" push. Runs on the maintenance queue, looks at most once an hour, and sends a user at most
 * one reminder a week (a Redis key, claimed before sending and released when nothing went out).
 */
import type { Db } from "@/db/application-transitions";
import { loadTopQuestions } from "@/db/handoff-killer";
import { getOvernightSettings } from "@/db/overnight-settings";
import { listRecentReportUsers } from "@/db/run-reports";
import { fixableOnce, stoppedApplications } from "@/domain/handoff-killer";
import { stoppedQuestionsMessage } from "@/domain/push-messages";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import type { SendPush } from "@/lib/push";

export const MIN_QUESTIONS = 3;
const WEEK_DAYS = 7;
const WEEK_S = WEEK_DAYS * 24 * 60 * 60;
const CHECK_KEY = "applyos:handoff-killer:checked";
const sentKey = (userId: string) => `applyos:handoff-killer:sent:${userId}`;

export interface OnceStore {
  set(key: string, value: string, mode: "EX", seconds: number, condition: "NX"): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
}

/** 10:00 to 20:00 in the user's time zone: a reminder never needs to wake anyone. */
function isDaytime(now: Date, timeZone: string): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(now));
  return hour >= 10 && hour < 20;
}

export async function runHandoffKillerPush(deps: {
  db: Db;
  redis: OnceStore;
  push: SendPush;
  keyring: EeoKeyring | null;
  now?: Date;
}): Promise<void> {
  const { db, redis, push, keyring, now = new Date() } = deps;
  if ((await redis.set(CHECK_KEY, "1", "EX", 3600, "NX")) !== "OK") return;
  for (const userId of await listRecentReportUsers(db, new Date(now.getTime() - WEEK_S * 1000))) {
    if ((await redis.get(sentKey(userId))) !== null) continue;
    if (!isDaytime(now, (await getOvernightSettings(db, userId)).timeZone)) continue;
    const questions = fixableOnce(await loadTopQuestions(db, userId, keyring, { days: WEEK_DAYS, now }));
    if (questions.length < MIN_QUESTIONS) continue;
    if ((await redis.set(sentKey(userId), "1", "EX", WEEK_S, "NX")) !== "OK") continue;
    const result = await push(userId, stoppedQuestionsMessage(questions.length, stoppedApplications(questions)));
    if (result.sent === 0) await redis.del(sentKey(userId));
  }
}
