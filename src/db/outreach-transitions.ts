// src/db/outreach-transitions.ts
import { and, eq, sql } from "drizzle-orm";
import {
  applications,
  outreachDrafts,
  outreachEvents,
  type OutreachChannel,
  type OutreachDraft,
  type OutreachStatus,
} from "@/db/schema";
import type { Db } from "@/db/application-transitions";
import { eventMetadataSchema } from "@/db/types";
import {
  assertOutreachTransition,
  buildOutreachPatch,
  OutreachTransitionError,
  type OutreachActor,
} from "@/domain/outreach-status";
import {
  approveOutreachDraftSchema,
  createOutreachDraftSchema,
  editOutreachDraftSchema,
} from "@/domain/outreach-schemas";

export type OutreachActorContext =
  | { readonly kind: "USER"; readonly userId: string }
  | { readonly kind: "WORKER" }
  | { readonly kind: "SYSTEM" };

const NOT_FOUND_MESSAGE = "Outreach draft not found";

/** Row-locks the draft. USER actors only see their own drafts, so a foreign id looks like NOT_FOUND. */
async function lockDraft(tx: Db, draftId: string, actor: OutreachActorContext): Promise<OutreachDraft> {
  const where =
    actor.kind === "USER"
      ? and(eq(outreachDrafts.id, draftId), eq(outreachDrafts.userId, actor.userId))
      : eq(outreachDrafts.id, draftId);
  const rows = await tx.select().from(outreachDrafts).where(where).for("update");
  const row = rows[0];
  if (!row) {
    throw new OutreachTransitionError("NOT_FOUND", NOT_FOUND_MESSAGE);
  }
  return row;
}

interface ContactFields {
  readonly channel: OutreachChannel;
  readonly recruiterEmail: string | null;
  readonly recruiterLinkedinUrl: string | null;
  readonly subject: string | null;
}

function assertDeliverable(fields: ContactFields): void {
  if (fields.channel === "EMAIL") {
    if (!fields.recruiterEmail) {
      throw new OutreachTransitionError("INVALID_CONTENT", "EMAIL drafts need a recruiter email");
    }
    if (!fields.subject || fields.subject.trim().length === 0) {
      throw new OutreachTransitionError("INVALID_CONTENT", "EMAIL drafts need a subject");
    }
  } else if (!fields.recruiterLinkedinUrl) {
    throw new OutreachTransitionError("INVALID_CONTENT", "LINKEDIN drafts need a LinkedIn profile URL");
  }
}

function actorKind(actor: OutreachActorContext): OutreachActor {
  return actor.kind;
}

async function insertEvent(
  tx: Db,
  event: {
    draftId: string;
    fromStatus: OutreachStatus | null;
    toStatus: OutreachStatus;
    actor: OutreachActor;
    message: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  await tx.insert(outreachEvents).values({
    draftId: event.draftId,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actor: event.actor,
    message: event.message,
    metadata: eventMetadataSchema.parse(event.metadata),
  });
}

interface TransitionParams {
  readonly draftId: string;
  readonly actor: OutreachActorContext;
  readonly to: OutreachStatus;
  readonly message: string;
  /** Required for APPROVED: the content version the user saw. */
  readonly expectedVersion?: number;
  /** Required for FAILED. Must not contain message text. */
  readonly failureReason?: string;
}

/**
 * Lock the row, validate the transition, apply it with a compare-and-swap on status, and write the
 * audit event, all in one transaction. Never log the returned row: it contains message text.
 */
async function transitionDraft(exec: Db, params: TransitionParams): Promise<OutreachDraft> {
  return exec.transaction(async (tx) => {
    const row = await lockDraft(tx, params.draftId, params.actor);

    assertOutreachTransition({
      from: row.status,
      to: params.to,
      channel: row.channel,
      actor: actorKind(params.actor),
    });

    if (params.to !== "APPROVED" && params.expectedVersion !== undefined && params.expectedVersion !== row.contentVersion) {
      throw new OutreachTransitionError("VERSION_MISMATCH", "The draft changed after this job was queued");
    }

    if (params.to === "APPROVED") {
      if (params.expectedVersion !== row.contentVersion) {
        throw new OutreachTransitionError(
          "VERSION_MISMATCH",
          "The draft changed since you opened it. Review the latest version before approving.",
        );
      }
      assertDeliverable(row);
    }

    if (params.to === "SENDING") {
      assertDeliverable(row);
      if (row.approvedVersion !== row.contentVersion) {
        throw new OutreachTransitionError("ILLEGAL_TRANSITION", "Approval does not match the current content");
      }
    }

    const patch = buildOutreachPatch({
      to: params.to,
      now: new Date(),
      contentVersion: row.contentVersion,
      ...(params.failureReason !== undefined ? { failureReason: params.failureReason } : {}),
    });

    const updated = await tx
      .update(outreachDrafts)
      .set(patch)
      .where(and(eq(outreachDrafts.id, row.id), eq(outreachDrafts.status, row.status)))
      .returning();
    const next = updated[0];
    if (!next) {
      throw new OutreachTransitionError("ILLEGAL_TRANSITION", "Draft changed concurrently; reload and retry");
    }

    await insertEvent(tx, {
      draftId: next.id,
      fromStatus: row.status,
      toStatus: next.status,
      actor: actorKind(params.actor),
      message: params.message,
      metadata: { contentVersion: next.contentVersion },
    });

    return next;
  });
}

/* -------------------------------------------------------------------------- */
/* Public operations                                                          */
/* -------------------------------------------------------------------------- */

/** Creates a DRAFT. `actor` is who produced it (WORKER for LLM output). Verifies the application belongs to the user. */
export async function createOutreachDraft(
  exec: Db,
  userId: string,
  actor: OutreachActor,
  input: unknown,
): Promise<OutreachDraft> {
  const data = createOutreachDraftSchema.parse(input);

  return exec.transaction(async (tx) => {
    if (data.applicationId) {
      const owned = await tx
        .select({ id: applications.id })
        .from(applications)
        .where(and(eq(applications.id, data.applicationId), eq(applications.userId, userId)))
        .limit(1);
      if (owned.length === 0) {
        throw new OutreachTransitionError("NOT_FOUND", "Application not found");
      }
    }

    const inserted = await tx
      .insert(outreachDrafts)
      .values({
        userId,
        applicationId: data.applicationId ?? null,
        channel: data.channel,
        recruiterName: data.recruiterName,
        recruiterEmail: data.recruiterEmail ?? null,
        recruiterLinkedinUrl: data.recruiterLinkedinUrl ?? null,
        subject: data.subject ?? null,
        generatedMessage: data.generatedMessage,
        model: data.model ?? null,
        promptVersion: data.promptVersion ?? null,
      })
      .returning();
    const row = inserted[0];
    if (!row) {
      throw new Error("Insert into outreach_drafts returned no row");
    }

    await insertEvent(tx, {
      draftId: row.id,
      fromStatus: null,
      toStatus: "DRAFT",
      actor,
      message: "Draft created",
      metadata: { contentVersion: row.contentVersion },
    });
    return row;
  });
}

/**
 * Edits content. Requires the version the user is looking at (prevents lost updates between tabs).
 * Bumps content_version; an edit while APPROVED revokes the approval and returns the draft to DRAFT.
 */
export async function editOutreachDraft(
  exec: Db,
  userId: string,
  draftId: string,
  input: unknown,
): Promise<OutreachDraft> {
  const data = editOutreachDraftSchema.parse(input);
  const actor: OutreachActorContext = { kind: "USER", userId };

  return exec.transaction(async (tx) => {
    const row = await lockDraft(tx, draftId, actor);

    if (row.status !== "DRAFT" && row.status !== "APPROVED") {
      throw new OutreachTransitionError("ILLEGAL_TRANSITION", `A ${row.status} draft can no longer be edited`);
    }
    if (row.contentVersion !== data.expectedVersion) {
      throw new OutreachTransitionError(
        "VERSION_MISMATCH",
        "The draft changed since you opened it. Reload to see the latest version.",
      );
    }

    const content = {
      recruiterName: data.recruiterName ?? row.recruiterName,
      recruiterEmail: data.recruiterEmail === undefined ? row.recruiterEmail : data.recruiterEmail,
      recruiterLinkedinUrl:
        data.recruiterLinkedinUrl === undefined ? row.recruiterLinkedinUrl : data.recruiterLinkedinUrl,
      subject: data.subject === undefined ? row.subject : data.subject,
      editedMessage: data.editedMessage === undefined ? row.editedMessage : data.editedMessage,
    };
    assertDeliverable({ channel: row.channel, ...content });

    const revokesApproval = row.status === "APPROVED";
    if (revokesApproval) {
      assertOutreachTransition({ from: "APPROVED", to: "DRAFT", channel: row.channel, actor: "USER" });
    }
    const patch = revokesApproval
      ? buildOutreachPatch({ to: "DRAFT", now: new Date(), contentVersion: row.contentVersion })
      : {};

    const updated = await tx
      .update(outreachDrafts)
      .set({
        ...content,
        ...patch,
        contentVersion: sql`${outreachDrafts.contentVersion} + 1`,
      })
      .where(and(eq(outreachDrafts.id, row.id), eq(outreachDrafts.status, row.status)))
      .returning();
    const next = updated[0];
    if (!next) {
      throw new OutreachTransitionError("ILLEGAL_TRANSITION", "Draft changed concurrently; reload and retry");
    }

    await insertEvent(tx, {
      draftId: next.id,
      fromStatus: row.status,
      toStatus: next.status,
      actor: "USER",
      message: revokesApproval ? "Draft edited; approval revoked" : "Draft edited",
      metadata: { contentVersion: next.contentVersion, approvalRevoked: revokesApproval },
    });
    return next;
  });
}

/** DRAFT -> APPROVED, bound to the content version the user saw. */
export function approveOutreachDraft(exec: Db, userId: string, input: unknown): Promise<OutreachDraft> {
  const data = approveOutreachDraftSchema.parse(input);
  return transitionDraft(exec, {
    draftId: data.draftId,
    actor: { kind: "USER", userId },
    to: "APPROVED",
    expectedVersion: data.expectedVersion,
    message: "Approved by user",
  });
}

/** DRAFT or APPROVED -> REJECTED. Terminal. */
export function rejectOutreachDraft(exec: Db, userId: string, draftId: string): Promise<OutreachDraft> {
  return transitionDraft(exec, {
    draftId,
    actor: { kind: "USER", userId },
    to: "REJECTED",
    message: "Rejected by user",
  });
}

/** APPROVED -> SENT after the user sent it themselves (LinkedIn, or their own mail client). */
export function markOutreachSentManually(exec: Db, userId: string, draftId: string): Promise<OutreachDraft> {
  return transitionDraft(exec, {
    draftId,
    actor: { kind: "USER", userId },
    to: "SENT",
    message: "Marked as sent by user",
  });
}

/** FAILED -> DRAFT. The user must review and approve again before any retry. */
export function reopenFailedOutreach(exec: Db, userId: string, draftId: string): Promise<OutreachDraft> {
  return transitionDraft(exec, {
    draftId,
    actor: { kind: "USER", userId },
    to: "DRAFT",
    message: "Reopened by user after failure",
  });
}

/**
 * Removes a draft and its history. Refused while SENDING: the message may be going out and the outcome still has to be
 * recorded. A send already queued for a deleted draft finds nothing to claim and does nothing.
 */
export async function deleteOutreachDraft(exec: Db, userId: string, draftId: string): Promise<void> {
  await exec.transaction(async (tx) => {
    // The row lock orders this against the worker's claim: whichever is second sees what the first did.
    const row = await lockDraft(tx, draftId, { kind: "USER", userId });
    if (row.status === "SENDING") {
      throw new OutreachTransitionError("ILLEGAL_TRANSITION", "A message being sent can't be deleted");
    }
    await tx.delete(outreachDrafts).where(and(eq(outreachDrafts.id, row.id), eq(outreachDrafts.userId, userId)));
  });
}

/**
 * Worker claim: APPROVED -> SENDING (EMAIL only). Call this BEFORE talking to the mail provider and send
 * only if it returns a draft. Use `effectiveMessage(draft)` for the body. Pass the content version the job was
 * queued for so a stale job can never send a newer version early.
 */
export function claimOutreachForSending(exec: Db, draftId: string, expectedVersion?: number): Promise<OutreachDraft> {
  return transitionDraft(exec, {
    draftId,
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    actor: { kind: "WORKER" },
    to: "SENDING",
    message: "Claimed for sending",
  });
}

/** SENDING -> SENT. */
export function completeOutreachSend(exec: Db, draftId: string): Promise<OutreachDraft> {
  return transitionDraft(exec, {
    draftId,
    actor: { kind: "WORKER" },
    to: "SENT",
    message: "Sent",
  });
}

/** SENDING -> FAILED. The reason must not contain message text. Delivery may be unknown, so never auto-retry. */
export function failOutreachSend(
  exec: Db,
  draftId: string,
  reason: string,
  actor: "WORKER" | "SYSTEM" = "WORKER",
): Promise<OutreachDraft> {
  return transitionDraft(exec, {
    draftId,
    actor: { kind: actor },
    to: "FAILED",
    message: "Send failed",
    failureReason: reason,
  });
}
