/**
 * Read-only, system-wide facts for the nightly digest. Only hosts, codes and counts are selected: never report entries,
 * event messages, answers or profile data. A job URL is reduced to its hostname here and goes no further.
 */
import { gte } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { listRecentFailureSnapshots } from "@/db/failure-snapshots";
import { applications, runReports, users } from "@/db/schema";
import { reportCountsSchema } from "@/domain/fill-report";
import type { DigestApplication, DigestInput } from "@/lib/improvement-digest";

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

export async function collectDigestFacts(db: Db, since: Date): Promise<Pick<DigestInput, "applications" | "reports" | "privateTerms" | "snapshots">> {
  const rows = await db
    .select({
      id: applications.id,
      url: applications.jobUrlNormalized,
      ats: applications.atsProvider,
      status: applications.status,
      failureCode: applications.failureCode,
      humanReason: applications.humanActionReason,
    })
    .from(applications)
    .where(gte(applications.updatedAt, since));
  const apps: DigestApplication[] = rows.map((r) => ({
    id: r.id,
    host: hostOf(r.url),
    ats: r.ats ?? "unknown",
    failureCode: r.status === "FAILED" ? r.failureCode : null,
    humanReason: r.humanReason,
  }));

  const reportRows = await db
    .select({ applicationId: runReports.applicationId, counts: runReports.counts })
    .from(runReports)
    .where(gte(runReports.createdAt, since));
  const reports = reportRows.flatMap((r) => {
    const counts = reportCountsSchema.safeParse(r.counts);
    return counts.success ? [{ applicationId: r.applicationId, counts: counts.data }] : [];
  });

  // Only ever used to REMOVE these from page labels.
  const people = await db.select({ name: users.name, email: users.email }).from(users);
  // Without their owners.
  const snapshots = await listRecentFailureSnapshots(db, since);
  return { applications: apps, reports, snapshots, privateTerms: people.flatMap((p) => [p.name, p.email].filter((v): v is string => Boolean(v))) };
}
