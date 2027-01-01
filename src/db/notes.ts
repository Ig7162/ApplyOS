/** Owner-scoped reads and writes of the user's note and tags on an application. Personal data: never log them. */
import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications } from "@/db/schema";
import { notesInput } from "@/domain/notes";

export interface Notes {
  note: string | null;
  tags: string[];
}

const mine = (userId: string, id: string) => and(eq(applications.id, id), eq(applications.userId, userId));

export async function getNotes(db: Db, userId: string, applicationId: string): Promise<Notes | null> {
  const [row] = await db.select({ note: applications.note, tags: applications.tags }).from(applications).where(mine(userId, applicationId));
  return row ?? null;
}

export async function saveNotes(db: Db, userId: string, applicationId: string, raw: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = notesInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Invalid request." };
  const rows = await db.update(applications).set(parsed.data).where(mine(userId, applicationId)).returning({ id: applications.id });
  return rows.length > 0 ? { ok: true } : { ok: false, error: "Application not found." };
}
