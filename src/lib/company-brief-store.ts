/** Company briefs live in Redis (no table), per user, for 7 days. Never logged. */
import { z } from "zod";
import { companySectionSchema, roleSectionSchema, type CompanySection } from "@/domain/company-brief";

export interface BriefRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", seconds: number): Promise<unknown>;
}

export const BRIEF_TTL_S = 7 * 24 * 3600;
const QUEUED_TTL_S = 5 * 60;
const FAILED_TTL_S = 3600;

const stateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("QUEUED") }),
  z.object({ state: z.literal("FAILED"), code: z.string() }),
  z.object({ state: z.literal("DONE"), company: companySectionSchema, role: roleSectionSchema, at: z.number() }),
]);
export type BriefState = z.infer<typeof stateSchema>;

const applicationKey = (userId: string, applicationId: string) => `applyos:brief:app:${userId}:${applicationId}`;
const companyKeyFor = (userId: string, host: string) => `applyos:brief:company:${userId}:${host}`;

async function read<T>(redis: BriefRedis, key: string, schema: z.ZodType<T>): Promise<T | null> {
  const raw = await redis.get(key);
  if (!raw) return null;
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

export const readBrief = (redis: BriefRedis, userId: string, applicationId: string) => read(redis, applicationKey(userId, applicationId), stateSchema);

export async function writeBrief(redis: BriefRedis, userId: string, applicationId: string, state: BriefState): Promise<void> {
  const ttl = state.state === "QUEUED" ? QUEUED_TTL_S : state.state === "FAILED" ? FAILED_TTL_S : BRIEF_TTL_S;
  await redis.set(applicationKey(userId, applicationId), JSON.stringify(state), "EX", ttl);
}

export const readCompany = (redis: BriefRedis, userId: string, host: string) => read(redis, companyKeyFor(userId, host), companySectionSchema);

export async function writeCompany(redis: BriefRedis, userId: string, host: string, section: CompanySection): Promise<void> {
  await redis.set(companyKeyFor(userId, host), JSON.stringify(section), "EX", BRIEF_TTL_S);
}
