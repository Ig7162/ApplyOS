import { and, asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { getContact } from "@/db/contacts";
import { candidateProfiles, contacts, referralAsks, type ReferralAsk } from "@/db/schema";
import { resumeDataSchema, type ResumeData } from "@/db/types";
import { cleanLine, type ReferralStatus } from "@/domain/contacts";
import { templateReferralAsk, type ReferralChannel } from "@/domain/referral-draft";
import type { GeneratedOutreach } from "@/domain/outreach-generation";

/**
 * Referral asks are kept apart from outreach_drafts on purpose: that table feeds an approval-and-send pipeline, and
 * nothing here may ever be sent by the app. Owner-scoped; message text is never logged.
 */

async function defaultResume(db: Db, userId: string): Promise<ResumeData | null> {
  const [row] = await db
    .select({ resumeData: candidateProfiles.resumeData })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  return row ? (resumeDataSchema.safeParse(row.resumeData).data ?? null) : null;
}

export interface NewAsk {
  contactId: string;
  role: string;
  channel: ReferralChannel;
}

/** Creates a DRAFT from the offline template, or returns the one already there. Null when the contact is not yours. */
export async function createReferralAsk(db: Db, userId: string, input: NewAsk): Promise<{ ask: ReferralAsk; created: boolean } | null> {
  const contact = await getContact(db, userId, input.contactId);
  if (!contact) return null;
  const role = cleanLine(input.role, 200);
  if (!role || !contact.company) return null;
  const resume = await defaultResume(db, userId);
  const draft = templateReferralAsk({
    channel: input.channel,
    contactFirstName: contact.firstName,
    company: contact.company,
    role,
    senderName: resume?.basics.fullName ?? "",
    relationship: contact.relationship,
    uncwAlum: contact.uncwAlum,
  });
  const [inserted] = await db
    .insert(referralAsks)
    .values({ userId, contactId: contact.id, company: contact.company, role, channel: input.channel, ...draft })
    .onConflictDoNothing()
    .returning();
  if (inserted) return { ask: inserted, created: true };
  const [existing] = await db
    .select()
    .from(referralAsks)
    .where(
      and(
        eq(referralAsks.userId, userId),
        eq(referralAsks.contactId, contact.id),
        eq(referralAsks.company, contact.company),
        eq(referralAsks.role, role),
        eq(referralAsks.channel, input.channel),
      ),
    )
    .limit(1);
  return existing ? { ask: existing, created: false } : null;
}

export async function listReferralAsks(db: Db, userId: string, contactIds: readonly string[]): Promise<ReferralAsk[]> {
  if (contactIds.length === 0) return [];
  return db
    .select()
    .from(referralAsks)
    .where(and(eq(referralAsks.userId, userId), inArray(referralAsks.contactId, [...contactIds])))
    .orderBy(asc(referralAsks.createdAt));
}

export async function setReferralStatus(db: Db, userId: string, id: string, status: ReferralStatus): Promise<boolean> {
  const rows = await db
    .update(referralAsks)
    .set({ status })
    .where(and(eq(referralAsks.id, id), eq(referralAsks.userId, userId)))
    .returning({ id: referralAsks.id });
  return rows.length > 0;
}

export async function deleteReferralAsk(db: Db, userId: string, id: string): Promise<void> {
  await db.delete(referralAsks).where(and(eq(referralAsks.id, id), eq(referralAsks.userId, userId)));
}

/** What the worker needs to rewrite a still-untouched template draft. Explicit columns: no email, link or notes. */
export async function getAskForWriting(db: Db, userId: string, id: string) {
  const [row] = await db
    .select({
      channel: referralAsks.channel,
      company: referralAsks.company,
      role: referralAsks.role,
      firstName: contacts.firstName,
      title: contacts.title,
    })
    .from(referralAsks)
    .innerJoin(contacts, eq(contacts.id, referralAsks.contactId))
    .where(
      and(
        eq(referralAsks.id, id),
        eq(referralAsks.userId, userId),
        eq(contacts.userId, userId),
        eq(referralAsks.status, "DRAFT"),
        eq(referralAsks.source, "template"),
      ),
    )
    .limit(1);
  if (!row) return null;
  const resume = await defaultResume(db, userId);
  return resume ? { ...row, resume } : null;
}

/** Only replaces a draft the user has not marked as sent in the meantime. */
export async function applyAiDraft(db: Db, userId: string, id: string, draft: GeneratedOutreach): Promise<boolean> {
  const rows = await db
    .update(referralAsks)
    .set({ subject: draft.subject, message: draft.message, source: "ai" })
    .where(and(eq(referralAsks.id, id), eq(referralAsks.userId, userId), eq(referralAsks.status, "DRAFT"), eq(referralAsks.source, "template")))
    .returning({ id: referralAsks.id });
  return rows.length > 0;
}
