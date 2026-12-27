import { desc, eq, gte, lt } from "drizzle-orm";
import { snapshotNodeSchema, SNAPSHOT_RETENTION_DAYS, type SnapshotNode } from "@/domain/failure-snapshot";
import type { Db } from "./application-transitions";
import { failureSnapshots } from "./schema";

export interface FailureSnapshotRow {
  id: string;
  ats: string;
  host: string;
  label: string;
  kind: string;
  outcome: string;
  structure: SnapshotNode;
}

/** `structure` must already be scrubbed (domain/failure-snapshot.ts). The owner is kept only so it can be deleted. */
export async function saveFailureSnapshot(db: Db, userId: string, row: Omit<FailureSnapshotRow, "id">): Promise<string> {
  const [saved] = await db
    .insert(failureSnapshots)
    .values({ userId, ...row, structure: snapshotNodeSchema.parse(row.structure) })
    .returning({ id: failureSnapshots.id });
  if (!saved) throw new Error("failure snapshot was not saved");
  return saved.id;
}

const columns = {
  id: failureSnapshots.id,
  ats: failureSnapshots.ats,
  host: failureSnapshots.host,
  label: failureSnapshots.label,
  kind: failureSnapshots.kind,
  outcome: failureSnapshots.outcome,
  structure: failureSnapshots.structure,
};

const valid = (rows: Array<Omit<FailureSnapshotRow, "structure"> & { structure: unknown }>): FailureSnapshotRow[] =>
  rows.flatMap((r) => {
    const structure = snapshotNodeSchema.safeParse(r.structure);
    return structure.success ? [{ ...r, structure: structure.data }] : [];
  });

/** Newest first, across all users and without saying whose: for the nightly digest. */
export async function listRecentFailureSnapshots(db: Db, since: Date, limit = 100): Promise<FailureSnapshotRow[]> {
  return valid(await db.select(columns).from(failureSnapshots).where(gte(failureSnapshots.createdAt, since)).orderBy(desc(failureSnapshots.createdAt)).limit(limit));
}

/** For the developer's fixture script only; never exposed to the web app. */
export async function getFailureSnapshot(db: Db, id: string): Promise<FailureSnapshotRow | null> {
  return valid(await db.select(columns).from(failureSnapshots).where(eq(failureSnapshots.id, id)))[0] ?? null;
}

export async function deleteOldFailureSnapshots(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - SNAPSHOT_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  return (await db.delete(failureSnapshots).where(lt(failureSnapshots.createdAt, cutoff)).returning({ id: failureSnapshots.id })).length;
}
