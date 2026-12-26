/** Found people live only in Redis, per (user, application), for 7 days. No table. Never logged. */
import { z } from "zod";
import { personSchema } from "@/domain/hiring-manager";
import type { BriefRedis } from "./company-brief-store";

export const PEOPLE_TTL_S = 7 * 24 * 3600;
const QUEUED_TTL_S = 5 * 60;
const FAILED_TTL_S = 3600;

const findSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("QUEUED") }),
  z.object({ state: z.literal("FAILED"), code: z.string() }),
  z.object({ state: z.literal("DONE"), people: z.array(personSchema) }),
]);
export type FindState = z.infer<typeof findSchema>;
const noteSchema = z.object({ state: z.enum(["QUEUED", "DONE", "FAILED"]) });
export type NoteState = z.infer<typeof noteSchema>["state"];

const findKey = (userId: string, applicationId: string) => `applyos:hiring:${userId}:${applicationId}`;
const noteKey = (userId: string, applicationId: string) => `applyos:hiring-note:${userId}:${applicationId}`;

async function read<T>(redis: BriefRedis, key: string, schema: z.ZodType<T>): Promise<T | null> {
  try {
    const raw = await redis.get(key);
    return raw ? schema.parse(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export const readFind = (redis: BriefRedis, userId: string, applicationId: string) => read(redis, findKey(userId, applicationId), findSchema);
export async function writeFind(redis: BriefRedis, userId: string, applicationId: string, state: FindState): Promise<void> {
  const ttl = state.state === "DONE" ? PEOPLE_TTL_S : state.state === "QUEUED" ? QUEUED_TTL_S : FAILED_TTL_S;
  await redis.set(findKey(userId, applicationId), JSON.stringify(state), "EX", ttl);
}

export const readNote = async (redis: BriefRedis, userId: string, applicationId: string) =>
  (await read(redis, noteKey(userId, applicationId), noteSchema))?.state ?? null;
export async function writeNote(redis: BriefRedis, userId: string, applicationId: string, state: NoteState): Promise<void> {
  await redis.set(noteKey(userId, applicationId), JSON.stringify({ state }), "EX", state === "QUEUED" ? QUEUED_TTL_S : FAILED_TTL_S);
}
