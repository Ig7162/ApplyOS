/** Owner-scoped reads and the setting behind the per-company cap on automatic queueing (domain/company-cap.ts). */
import { and, eq, gte } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, userSettings } from "@/db/schema";
import { companyCapSchema, companyCapSince, DEFAULT_COMPANY_CAP, type CompanyApplication } from "@/domain/company-cap";

export async function getCompanyCap(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ cap: userSettings.companyAutoCap }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  return row?.cap ?? DEFAULT_COMPANY_CAP;
}

export async function setCompanyCap(db: Db, userId: string, raw: unknown): Promise<number> {
  const cap = companyCapSchema.parse(raw);
  await db
    .insert(userSettings)
    .values({ userId, companyAutoCap: cap })
    .onConflictDoUpdate({ target: userSettings.userId, set: { companyAutoCap: cap, updatedAt: new Date() } });
  return cap;
}

/** The company of every application this user started in the counting window, discarded ones included. */
export async function recentCompanies(db: Db, userId: string, now: Date): Promise<string[]> {
  const rows = await db
    .select({ company: applications.company })
    .from(applications)
    .where(and(eq(applications.userId, userId), gte(applications.createdAt, companyCapSince(now))));
  return rows.map((r) => r.company);
}

export async function listCompanyApplications(db: Db, userId: string): Promise<CompanyApplication[]> {
  const rows = await db
    .select({ id: applications.id, company: applications.company, createdAt: applications.createdAt, submittedAt: applications.submittedAt, code: applications.failureCode })
    .from(applications)
    .where(eq(applications.userId, userId));
  return rows.map(({ code, ...r }) => ({ ...r, discarded: code === "CANCELLED" }));
}
