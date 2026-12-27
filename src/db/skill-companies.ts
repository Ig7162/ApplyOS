/** Companies from the user's applications and matches, and each one's already-captured context. Nothing is fetched. */
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { getPostingText } from "@/db/ats-mirror";
import { listJobMatches } from "@/db/jobs";
import { applications } from "@/db/schema";
import { companyContext } from "@/domain/company-project";
import { jobSignalsSchema } from "@/domain/job-signals";
import type { PlanCompany } from "@/domain/skill-plan";
import { getBriefView } from "@/lib/company-brief-service";
import type { BriefRedis } from "@/lib/company-brief-store";

export interface CompanyChoice {
  /** "app:<applicationId>" or "match:<matchId>". */
  ref: string;
  company: string;
}

const MAX_CHOICES = 100;

const applicationRows = (db: Db, userId: string) =>
  db.select({ id: applications.id, company: applications.company }).from(applications).where(eq(applications.userId, userId)).orderBy(desc(applications.createdAt));
const matchRows = (db: Db, userId: string) => listJobMatches(db, userId, ["NEW", "SAVED", "QUEUED"], 300, { newestFirst: true });

/** One per company, applications first (they hold the posting and any brief). */
export async function listCompanyChoices(db: Db, userId: string): Promise<CompanyChoice[]> {
  const [apps, matches] = await Promise.all([applicationRows(db, userId), matchRows(db, userId)]);
  const seen = new Map<string, CompanyChoice>();
  for (const c of [
    ...apps.map((a) => ({ ref: `app:${a.id}`, company: a.company })),
    ...matches.map((m) => ({ ref: `match:${m.matchId}`, company: m.company })),
  ]) {
    const key = c.company.trim().toLowerCase();
    if (key && !seen.has(key)) seen.set(key, c);
  }
  return [...seen.values()].slice(0, MAX_CHOICES).sort((a, b) => a.company.localeCompare(b.company));
}

/** Null when the reference is not this user's. A Redis failure only means no brief. */
export async function loadCompanyContext(db: Db, redis: BriefRedis, userId: string, ref: string): Promise<PlanCompany | null> {
  const [kind, raw] = ref.split(":");
  const id = z.string().uuid().safeParse(raw);
  if (!id.success) return null;
  if (kind === "match") {
    const match = (await listJobMatches(db, userId, ["NEW", "SAVED", "QUEUED"], 1000, { newestFirst: true })).find((m) => m.matchId === id.data);
    if (!match?.company.trim()) return null;
    const signals = jobSignalsSchema.safeParse(match.signals);
    return companyContext({ name: match.company, tech: signals.success ? signals.data.tech : [] });
  }
  if (kind !== "app") return null;
  // Picked from the newest application for that company, or the one whose Job fit panel linked here.
  const app = (await applicationRows(db, userId)).find((a) => a.id === id.data);
  if (!app?.company.trim()) return null;
  const brief = await getBriefView(db, redis, userId, app.id).catch(() => null);
  return companyContext({ name: app.company, brief, posting: await getPostingText(db, userId, app.id) });
}
