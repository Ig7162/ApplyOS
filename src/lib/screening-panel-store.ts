/** Mock screening results live in Redis (no table) for 7 days, per (user, application, attempt, resume). Never logged. */
import { z } from "zod";
import { personaResultSchema } from "@/domain/screening-panel";
import type { BriefRedis } from "./company-brief-store";

export type ScreeningRedis = BriefRedis;

export const SCREENING_TTL_S = 7 * 24 * 3600;
const QUEUED_TTL_S = 5 * 60;
const FAILED_TTL_S = 3600;

const stateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("QUEUED") }),
  z.object({ state: z.literal("FAILED"), code: z.string() }),
  z.object({ state: z.literal("DONE"), personas: z.array(personaResultSchema).max(3) }),
]);
export type ScreeningState = z.infer<typeof stateSchema>;

export interface ScreeningRef {
  userId: string;
  applicationId: string;
  attempt: number;
  resumeVersion: string;
}

export const screeningKey = (r: ScreeningRef) => `applyos:screening:${r.userId}:${r.applicationId}:${r.attempt}:${r.resumeVersion}`;
/** Marks that this application has a result for some version, so the card can say it is out of date. */
const ranKey = (r: ScreeningRef) => `applyos:screening:ran:${r.userId}:${r.applicationId}`;

export async function readScreening(redis: ScreeningRedis, ref: ScreeningRef): Promise<ScreeningState | null> {
  const raw = await redis.get(screeningKey(ref));
  if (!raw) return null;
  try {
    return stateSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function writeScreening(redis: ScreeningRedis, ref: ScreeningRef, state: ScreeningState): Promise<void> {
  const ttl = state.state === "QUEUED" ? QUEUED_TTL_S : state.state === "FAILED" ? FAILED_TTL_S : SCREENING_TTL_S;
  await redis.set(screeningKey(ref), JSON.stringify(state), "EX", ttl);
  if (state.state === "DONE") await redis.set(ranKey(ref), "1", "EX", SCREENING_TTL_S);
}

export const hasRunBefore = async (redis: ScreeningRedis, ref: ScreeningRef) => (await redis.get(ranKey(ref))) !== null;
