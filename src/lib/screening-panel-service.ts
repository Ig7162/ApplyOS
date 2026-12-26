/** Web side of the mock screening panel: ownership, daily cap, what to show. */
import type { Db } from "@/db/application-transitions";
import { getScreeningSubject } from "@/db/screening-panel";
import { fitsTailoredResume, type PersonaResult } from "@/domain/screening-panel";
import type { EeoKeyring } from "./eeo-crypto";
import type { CounterRedis } from "./generation-quota";
import { hasRunBefore, readScreening, writeScreening, type ScreeningRedis } from "./screening-panel-store";

export const SCREENINGS_PER_DAY = 10;

export interface ScreeningView {
  state: "NONE" | "OUTDATED" | "QUEUED" | "FAILED" | "DONE";
  code?: string;
  personas: (Omit<PersonaResult, "suggestions"> & { suggestions: { text: string; apply: boolean }[] })[];
  knockouts: string[];
  hasPosting: boolean;
  tailored: boolean;
}

export async function consumeScreeningQuota(redis: CounterRedis, userId: string, now = Date.now()): Promise<boolean> {
  const key = `applyos:screening-cap:${userId}:${Math.floor(now / 86_400_000)}`;
  const used = await redis.incr(key);
  await redis.expire(key, 2 * 86_400);
  return used <= SCREENINGS_PER_DAY;
}

async function load(db: Db, redis: ScreeningRedis, userId: string, applicationId: string, keyring: EeoKeyring | null) {
  const subject = await getScreeningSubject(db, userId, applicationId, keyring);
  if (!subject) return null;
  const ref = { userId, applicationId, attempt: subject.attempt, resumeVersion: subject.resumeVersion };
  const stored = await readScreening(redis, ref);
  const view: ScreeningView = {
    state: stored?.state ?? ((await hasRunBefore(redis, ref)) ? "OUTDATED" : "NONE"),
    ...(stored?.state === "FAILED" ? { code: stored.code } : {}),
    personas:
      stored?.state === "DONE"
        ? stored.personas.map((p) => ({
            ...p,
            suggestions: p.suggestions.map((text) => ({ text, apply: subject.status !== "SUBMITTED" && fitsTailoredResume(text) })),
          }))
        : [],
    knockouts: subject.knockouts,
    hasPosting: subject.inputs.posting !== "",
    tailored: subject.tailored,
  };
  return { ref, view };
}

/** Null when the application is not this user's. */
export async function getScreeningView(db: Db, redis: ScreeningRedis, userId: string, applicationId: string, keyring: EeoKeyring | null): Promise<ScreeningView | null> {
  return (await load(db, redis, userId, applicationId, keyring))?.view ?? null;
}

export async function requestScreening(
  d: { db: Db; redis: ScreeningRedis & CounterRedis; keyring: EeoKeyring | null; enqueue: (userId: string, applicationId: string) => Promise<unknown> },
  userId: string,
  applicationId: string,
): Promise<ScreeningView | null> {
  const found = await load(d.db, d.redis, userId, applicationId, d.keyring);
  // A finished result for this exact attempt and resume is not paid for twice.
  if (!found || found.view.state === "QUEUED" || found.view.state === "DONE") return found?.view ?? null;
  if (!(await consumeScreeningQuota(d.redis, userId))) return { ...found.view, state: "FAILED", code: "TOO_MANY_TODAY" };
  await writeScreening(d.redis, found.ref, { state: "QUEUED" });
  await d.enqueue(userId, applicationId);
  return { ...found.view, state: "QUEUED" };
}
