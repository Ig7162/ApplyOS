/**
 * "5 questions would finish 3 jobs": one message for the whole deck, when it holds a question the user has not been
 * told about, at most once an hour. Quiet hours are the sender's (lib/push.ts): a message that did not go out stays
 * unannounced and the hourly sweep tries again. Counts only.
 */
import { and, eq, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getOvernightSettings } from "@/db/overnight-settings";
import { cardId, loadDeck } from "@/db/question-deck";
import { applications, formXrays } from "@/db/schema";
import { questionsMessage } from "@/domain/push-messages";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import type { SendPush } from "@/lib/push";

export interface OnceStore {
  set(key: string, value: string, mode: "EX", seconds: number, condition?: "NX"): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<unknown>;
}

export const DECK_PUSH_EVERY_S = 60 * 60;
const KNOWN_S = 30 * 24 * 60 * 60;
const CHECK_KEY = "applyos:deck:checked";
export const deckSentKey = (userId: string) => `applyos:deck:sent:${userId}`;
const knownKey = (userId: string) => `applyos:deck:known:${userId}`;

export interface DeckPushDeps {
  db: Db;
  redis: OnceStore;
  push: SendPush;
  keyring: EeoKeyring | null;
}

/**
 * True when the deck holds a question of `applicationId` (or, without one, any question): its "needs you" push is then
 * this message's to give.
 */
export async function pushDeck(d: DeckPushDeps & { userId: string; applicationId?: string | undefined }): Promise<boolean> {
  const { deck } = await loadDeck(d.db, d.userId, d.keyring);
  const cards = deck.cards.filter((c) => c.type !== "form");
  const covered = d.applicationId === undefined ? cards.length > 0 : cards.some((c) => c.members.some((m) => m.applicationId === d.applicationId));
  if (!covered) return false;
  const ids = cards.map((c) => cardId(c.key));
  const known = new Set((await d.redis.get(knownKey(d.userId)))?.split(",") ?? []);
  if (ids.every((id) => known.has(id))) return true;
  if ((await d.redis.set(deckSentKey(d.userId), "1", "EX", DECK_PUSH_EVERY_S, "NX")) !== "OK") return true;
  const result = await d.push(d.userId, questionsMessage(deck.questions, deck.waitingJobs, deck.finishable));
  if (result.sent === 0) await d.redis.del(deckSentKey(d.userId));
  else await d.redis.set(knownKey(d.userId), ids.join(","), "EX", KNOWN_S);
  return true;
}

/** 10:00 to 20:00 in the user's time zone: what piled up never needs to wake anyone. */
function isDaytime(now: Date, timeZone: string): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23" }).format(now));
  return hour >= 10 && hour < 20;
}

/** On the maintenance queue, looks at most once an hour: questions that arrived while a message could not go out. */
export async function runDeckSweep(d: DeckPushDeps & { now?: Date }): Promise<void> {
  const now = d.now ?? new Date();
  if ((await d.redis.set(CHECK_KEY, "1", "EX", DECK_PUSH_EVERY_S, "NX")) !== "OK") return;
  const users = await d.db
    .selectDistinct({ userId: applications.userId })
    .from(applications)
    .leftJoin(formXrays, eq(formXrays.applicationId, applications.id))
    .where(
      or(
        eq(applications.status, "AWAITING_HUMAN"),
        and(eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED")),
        and(eq(applications.status, "QUEUED"), eq(formXrays.state, "DONE")),
      ),
    );
  for (const { userId } of users) {
    if (!isDaytime(now, (await getOvernightSettings(d.db, userId)).timeZone)) continue;
    await pushDeck({ ...d, userId });
  }
}
