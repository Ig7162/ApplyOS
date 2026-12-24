/** Web side of the company brief: ownership, rate limit, what to show. */
import type { Db } from "@/db/application-transitions";
import { getBriefSubject } from "@/db/company-brief";
import { deriveCompanyHost, type CompanySection, type RoleSection } from "@/domain/company-brief";
import { readBrief, readCompany, writeBrief, type BriefRedis } from "./company-brief-store";
import { consumeGenerationQuota, type CounterRedis } from "./generation-quota";

export const BRIEFS_PER_HOUR = 20;

export interface BriefView {
  state: "NONE" | "QUEUED" | "FAILED" | "DONE";
  code?: string;
  company: CompanySection | null;
  role: RoleSection | null;
}

/** Null when the application is not this user's. */
export async function getBriefView(db: Db, redis: BriefRedis, userId: string, applicationId: string): Promise<BriefView | null> {
  const subject = await getBriefSubject(db, userId, applicationId);
  if (!subject) return null;
  const own = await readBrief(redis, userId, applicationId);
  if (own?.state === "DONE") return { state: "DONE", company: own.company, role: own.role };
  // Another application at the same company already has the company half.
  const host = deriveCompanyHost(subject);
  const company = host ? await readCompany(redis, userId, host) : null;
  return { state: own?.state ?? "NONE", ...(own?.state === "FAILED" ? { code: own.code } : {}), company, role: null };
}

export async function requestBrief(
  d: { db: Db; redis: BriefRedis & CounterRedis; enqueue: (userId: string, applicationId: string) => Promise<unknown> },
  userId: string,
  applicationId: string,
): Promise<BriefView | null> {
  const view = await getBriefView(d.db, d.redis, userId, applicationId);
  if (!view || view.state === "QUEUED") return view;
  if (!(await consumeGenerationQuota(d.redis, `brief:${userId}`, BRIEFS_PER_HOUR)).allowed) {
    return { ...view, state: "FAILED", code: "TOO_MANY_THIS_HOUR" };
  }
  await writeBrief(d.redis, userId, applicationId, { state: "QUEUED" });
  await d.enqueue(userId, applicationId);
  return { ...view, state: "QUEUED", role: null };
}
