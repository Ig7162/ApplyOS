/** Loads what domain/handoff-groups.ts needs. Scoped by `userId` throughout. */
import { and, desc, eq, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getRunReport } from "@/db/run-reports";
import { applications } from "@/db/schema";
import { groupHandoffs, type GroupCandidate, type HandoffGroup } from "@/domain/handoff-groups";
import type { EeoKeyring } from "@/lib/eeo-crypto";

/** Newest first, so a long tail of old prepared applications cannot crowd out current ones. */
const MAX_APPLICATIONS = 200;

export async function loadHandoffGroups(db: Db, userId: string, keyring: EeoKeyring | null): Promise<HandoffGroup[]> {
  const rows = await db
    .select({
      id: applications.id, company: applications.company, role: applications.role, status: applications.status,
      waitingSince: applications.awaitingHumanSince, failedAt: applications.failedAt,
    })
    .from(applications)
    .where(
      and(
        eq(applications.userId, userId),
        or(eq(applications.status, "AWAITING_HUMAN"), and(eq(applications.status, "FAILED"), eq(applications.failureCode, "PREPARED"))),
      ),
    )
    .orderBy(desc(applications.queuedAt))
    .limit(MAX_APPLICATIONS);
  if (rows.length < 2) return [];

  const candidates: GroupCandidate[] = [];
  for (const row of rows) {
    const report = await getRunReport(db, userId, row.id, keyring);
    if (!report?.readable) continue;
    const { needsYou, ai, filled, autoAck, skipped } = report.view;
    const waiting = row.status === "AWAITING_HUMAN";
    candidates.push({
      applicationId: row.id, company: row.company, role: row.role,
      mode: waiting ? "waiting" : "prepared",
      since: (waiting ? row.waitingSince : row.failedAt) ?? new Date(0),
      entries: [...needsYou, ...ai, ...filled, ...autoAck, ...skipped],
    });
  }
  return groupHandoffs(candidates);
}
