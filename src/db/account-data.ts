import { and, count, eq, isNotNull } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { countSentRecords } from "@/db/sent-records";
import {
  applications, baseResumes, candidateProfiles, contacts, coverLetters, learnedAnswers, mailConnections, tailoredResumes, users, verifications, workdayAccounts,
} from "@/db/schema";
import { isLive } from "@/domain/application-status";
import type { DataCounts } from "@/domain/your-data";

/** How much of each kind the user has here. Counts only: no value is read. */
export async function loadDataCounts(db: Db, userId: string): Promise<DataCounts> {
  const [answers, apps, uploads, tailored, letters, people, workday, mail, sent, extras] = await Promise.all([
    db.select({ n: count() }).from(learnedAnswers).where(eq(learnedAnswers.userId, userId)),
    db.select({ n: count() }).from(applications).where(eq(applications.userId, userId)),
    db.select({ n: count() }).from(candidateProfiles).where(and(eq(candidateProfiles.userId, userId), isNotNull(candidateProfiles.baseResumeKey))),
    db.select({ n: count() }).from(tailoredResumes).where(eq(tailoredResumes.userId, userId)),
    db.select({ n: count() }).from(coverLetters).where(eq(coverLetters.userId, userId)),
    db.select({ n: count() }).from(contacts).where(eq(contacts.userId, userId)),
    db.select({ n: count() }).from(workdayAccounts).where(eq(workdayAccounts.userId, userId)),
    db.select({ n: count() }).from(mailConnections).where(eq(mailConnections.userId, userId)),
    countSentRecords(db, userId),
    db.select({ n: count() }).from(baseResumes).where(eq(baseResumes.userId, userId)),
  ]);
  const n = (rows: { n: number }[]) => rows[0]?.n ?? 0;
  return {
    savedAnswers: n(answers), applications: n(apps), documents: n(uploads) + n(extras) + n(tailored) + n(letters),
    contacts: n(people), workdayAccounts: n(workday), sentRecords: sent, mailConnected: n(mail) > 0,
  };
}

/** The applications a worker may still be filling. */
export async function liveApplicationIds(db: Db, userId: string): Promise<string[]> {
  const rows = await db.select({ id: applications.id, status: applications.status }).from(applications).where(eq(applications.userId, userId));
  return rows.filter((r) => isLive(r.status)).map((r) => r.id);
}

/** True when nobody else has an account here. */
export async function isOnlyUser(db: Db, userId: string): Promise<boolean> {
  const rows = await db.select({ id: users.id }).from(users).limit(2);
  return rows.every((r) => r.id === userId);
}

export type DeleteUserResult = { deleted: true; applicationIds: string[] } | { deleted: false; live: number };

/**
 * Deletes the user and every row that is theirs, in one transaction. `removeFiles` runs last inside it: if a file cannot
 * be removed, the account stays and the user can try again, so no file is left with nobody to ask for it.
 *
 * The user row is locked first, so nothing can be added for them meanwhile; a job that is running stops the whole thing.
 */
export async function deleteUserData(db: Db, userId: string, removeFiles: () => Promise<void>): Promise<DeleteUserResult> {
  return db.transaction(async (tx): Promise<DeleteUserResult> => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    const apps = await tx
      .select({ id: applications.id, status: applications.status })
      .from(applications)
      .where(eq(applications.userId, userId))
      .orderBy(applications.id)
      .for("update");
    const live = apps.filter((a) => isLive(a.status)).length;
    if (live > 0) return { deleted: false, live };
    // Before the user: an application holds on to its profile (ON DELETE RESTRICT).
    await tx.delete(applications).where(eq(applications.userId, userId));
    // Open password reset links: they name the user without a foreign key.
    await tx.delete(verifications).where(eq(verifications.value, userId));
    await tx.delete(users).where(eq(users.id, userId));
    await removeFiles();
    return { deleted: true, applicationIds: apps.map((a) => a.id) };
  });
}
