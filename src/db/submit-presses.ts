import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, submitPresses } from "@/db/schema";
import { UNKNOWN_DEVICE, type PressDevice, type SubmitPress } from "@/domain/submit-press";

/** The record of which device sent an application, or was at the controls (domain/submit-press.ts). */

export async function recordPress(
  db: Db,
  p: { userId: string; applicationId: string; attempt: number; kind: SubmitPress["kind"]; device?: PressDevice | undefined; at?: Date },
): Promise<string> {
  const at = p.at ?? new Date();
  const [row] = await db
    .insert(submitPresses)
    .values({
      userId: p.userId, applicationId: p.applicationId, attempt: p.attempt, kind: p.kind,
      sessionId: p.device?.sessionId ?? null, signedInAt: p.device?.signedInAt ?? null, device: p.device?.device ?? UNKNOWN_DEVICE,
      createdAt: at, lastAt: at,
    })
    .returning({ id: submitPresses.id });
  return row!.id;
}

/** More input from the same live view. */
export async function extendPress(db: Db, id: string, at: Date): Promise<void> {
  await db.update(submitPresses).set({ lastAt: at }).where(eq(submitPresses.id, id));
}

/** This application's current attempt only, for its owner, oldest first. */
export async function listPresses(db: Db, userId: string, applicationId: string): Promise<SubmitPress[]> {
  return db
    .select({
      kind: submitPresses.kind, device: submitPresses.device, signedInAt: submitPresses.signedInAt,
      createdAt: submitPresses.createdAt, lastAt: submitPresses.lastAt,
    })
    .from(submitPresses)
    .innerJoin(applications, and(eq(applications.id, submitPresses.applicationId), sql`${applications.attemptCount} = ${submitPresses.attempt}`))
    .where(and(eq(submitPresses.userId, userId), eq(applications.userId, userId), eq(submitPresses.applicationId, applicationId)))
    .orderBy(asc(submitPresses.createdAt));
}
