import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications } from "@/db/schema";

export interface LiveSummary {
  id: string;
  status: (typeof applications.$inferSelect)["status"];
  attemptCount: number;
  company: string;
  role: string;
  failureCode: string | null;
  humanActionReason: string | null;
}

/** Owner-scoped, explicit-column read used by the live page and its actions. Null when not found or not yours. */
export async function getOwnedLiveSummary(db: Db, userId: string, applicationId: string): Promise<LiveSummary | null> {
  const [row] = await db
    .select({
      id: applications.id,
      status: applications.status,
      attemptCount: applications.attemptCount,
      company: applications.company,
      role: applications.role,
      failureCode: applications.failureCode,
      humanActionReason: applications.humanActionReason,
    })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  return row ?? null;
}
