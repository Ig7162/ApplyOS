/**
 * Stored proofs (domain/proof.ts). Every read and write is scoped by user; a read returns only the proof of the
 * application's CURRENT attempt, so an old one is never shown as current. Counts and scrubbed labels only.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, formProofs } from "@/db/schema";
import { isProven, proofResultSchema, rejudged, type ProofResult } from "@/domain/proof";

export interface StoredProof {
  result: ProofResult;
  /** Everything proven (judged again from the stored counts, not only the flag). */
  proven: boolean;
  attempt: number;
  pictures: number;
}

export async function saveProof(db: Db, p: { userId: string; applicationId: string; attempt: number; result: ProofResult; pictures?: number }): Promise<boolean> {
  const [owned] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(and(eq(applications.id, p.applicationId), eq(applications.userId, p.userId)))
    .limit(1);
  if (!owned) return false;
  const result = proofResultSchema.parse(p.result);
  const row = { attempt: p.attempt, result, proven: isProven(result), pictures: p.pictures ?? 0, createdAt: new Date() };
  await db
    .insert(formProofs)
    .values({ applicationId: p.applicationId, userId: p.userId, ...row })
    .onConflictDoUpdate({ target: formProofs.applicationId, set: row, setWhere: eq(formProofs.userId, p.userId) });
  return true;
}

/** Current proofs of these applications, by application id. */
export async function listProofs(db: Db, userId: string, applicationIds: readonly string[]): Promise<Map<string, StoredProof>> {
  if (applicationIds.length === 0) return new Map();
  const rows = await db
    .select({ id: formProofs.applicationId, result: formProofs.result, proven: formProofs.proven, attempt: formProofs.attempt, pictures: formProofs.pictures })
    .from(formProofs)
    .innerJoin(applications, and(eq(applications.id, formProofs.applicationId), eq(applications.attemptCount, formProofs.attempt)))
    .where(and(eq(formProofs.userId, userId), eq(applications.userId, userId), inArray(formProofs.applicationId, [...applicationIds])));
  return new Map(
    rows.flatMap((r) => {
      const result = proofResultSchema.safeParse(r.result);
      if (!result.success) return [];
      const judged = rejudged(result.data);
      return [[r.id, { result: judged, proven: r.proven && isProven(judged), attempt: r.attempt, pictures: r.pictures }] as const];
    }),
  );
}

export async function getProof(db: Db, userId: string, applicationId: string): Promise<StoredProof | null> {
  return (await listProofs(db, userId, [applicationId])).get(applicationId) ?? null;
}

export async function deleteProof(db: Db, userId: string, applicationId: string): Promise<void> {
  await db.delete(formProofs).where(and(eq(formProofs.applicationId, applicationId), eq(formProofs.userId, userId)));
}
