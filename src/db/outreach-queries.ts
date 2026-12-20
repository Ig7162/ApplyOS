import { desc, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { applications, outreachDrafts, type OutreachChannel, type OutreachStatus } from "@/db/schema";

/** Message text is included on purpose (the owner reviews it). Never log these rows. */
export interface OutreachListItem {
  id: string;
  channel: OutreachChannel;
  status: OutreachStatus;
  recruiterName: string;
  recruiterEmail: string | null;
  recruiterLinkedinUrl: string | null;
  subject: string | null;
  generatedMessage: string;
  editedMessage: string | null;
  contentVersion: number;
  failureReason: string | null;
  createdAt: Date;
  company: string | null;
  role: string | null;
}

const STATUS_RANK: Readonly<Record<OutreachStatus, number>> = {
  DRAFT: 0,
  APPROVED: 1,
  FAILED: 2,
  SENDING: 3,
  SENT: 4,
  REJECTED: 5,
};

/** Owner-scoped, explicit columns. Drafts that need the user come first, then newest first. */
export async function listOwnedOutreachDrafts(db: Db, userId: string, limit = 100): Promise<OutreachListItem[]> {
  const rows = await db
    .select({
      id: outreachDrafts.id,
      channel: outreachDrafts.channel,
      status: outreachDrafts.status,
      recruiterName: outreachDrafts.recruiterName,
      recruiterEmail: outreachDrafts.recruiterEmail,
      recruiterLinkedinUrl: outreachDrafts.recruiterLinkedinUrl,
      subject: outreachDrafts.subject,
      generatedMessage: outreachDrafts.generatedMessage,
      editedMessage: outreachDrafts.editedMessage,
      contentVersion: outreachDrafts.contentVersion,
      failureReason: outreachDrafts.failureReason,
      createdAt: outreachDrafts.createdAt,
      company: applications.company,
      role: applications.role,
    })
    .from(outreachDrafts)
    .leftJoin(applications, eq(applications.id, outreachDrafts.applicationId))
    .where(eq(outreachDrafts.userId, userId))
    .orderBy(desc(outreachDrafts.createdAt), desc(outreachDrafts.id))
    .limit(limit);

  // Array.prototype.sort is stable, so newest-first order is kept within a status.
  return [...rows].sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status]);
}
