/** The polished "about" lives in Redis (no table): it is regenerated on demand, so losing it is harmless. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { sourceText, type SourceResume } from "@/domain/resume-facts";

export interface PolishRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
  del(key: string): Promise<unknown>;
}

const stateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("QUEUED") }),
  z.object({ state: z.literal("FAILED"), code: z.string() }),
  z.object({ state: z.literal("DONE"), about: z.string(), fingerprint: z.string() }),
]);
export type PolishState = z.infer<typeof stateSchema>;

const key = (userId: string) => `applyos:portfolio:polish:${userId}`;
const TTL_S = 90 * 24 * 3600;
const PENDING_TTL_S = 15 * 60;

/** Changes when the resume does, so a polish of older data is never shown. */
export const polishFingerprint = (source: SourceResume): string => createHash("sha256").update(sourceText(source)).digest("hex");

export async function readPolish(redis: PolishRedis, userId: string): Promise<PolishState | null> {
  const raw = await redis.get(key(userId));
  if (!raw) return null;
  try {
    return stateSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function writePolish(redis: PolishRedis, userId: string, state: PolishState): Promise<void> {
  await redis.set(key(userId), JSON.stringify(state), "EX", state.state === "QUEUED" ? PENDING_TTL_S : TTL_S);
}

export async function clearPolish(redis: PolishRedis, userId: string): Promise<void> {
  await redis.del(key(userId));
}
