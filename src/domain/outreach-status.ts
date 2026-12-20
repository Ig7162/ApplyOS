// src/domain/outreach-status.ts
import type { OutreachChannel, OutreachStatus } from "@/db/schema";

/**
 * Outreach draft state machine. This is the only place outreach transitions are defined.
 *
 * | From     | To       | Actor          | Notes                                              |
 * |----------|----------|----------------|----------------------------------------------------|
 * | DRAFT    | APPROVED | USER           | must present the content version the user saw      |
 * | DRAFT    | REJECTED | USER           |                                                    |
 * | APPROVED | DRAFT    | USER           | any content edit revokes approval                  |
 * | APPROVED | REJECTED | USER           |                                                    |
 * | APPROVED | SENDING  | WORKER         | EMAIL only; claim before talking to the mail API   |
 * | APPROVED | SENT     | USER           | user sent it manually (LinkedIn, or own mail app)  |
 * | SENDING  | SENT     | WORKER, SYSTEM |                                                    |
 * | SENDING  | FAILED   | WORKER, SYSTEM | reason required; delivery may be unknown           |
 * | FAILED   | DRAFT    | USER           | re-review and re-approve before any retry          |
 * | SENT, REJECTED: terminal                                                                 |
 */

export type OutreachActor = "USER" | "WORKER" | "SYSTEM";

export type OutreachErrorCode = "NOT_FOUND" | "ILLEGAL_TRANSITION" | "VERSION_MISMATCH" | "INVALID_CONTENT";

export class OutreachTransitionError extends Error {
  readonly code: OutreachErrorCode;

  constructor(code: OutreachErrorCode, message: string) {
    super(message);
    this.name = "OutreachTransitionError";
    this.code = code;
  }
}

interface TransitionRule {
  readonly to: OutreachStatus;
  readonly actors: readonly OutreachActor[];
}

const RULES: Readonly<Record<OutreachStatus, readonly TransitionRule[]>> = {
  DRAFT: [
    { to: "APPROVED", actors: ["USER"] },
    { to: "REJECTED", actors: ["USER"] },
  ],
  APPROVED: [
    { to: "DRAFT", actors: ["USER"] },
    { to: "REJECTED", actors: ["USER"] },
    { to: "SENDING", actors: ["WORKER"] },
    { to: "SENT", actors: ["USER"] },
  ],
  SENDING: [
    { to: "SENT", actors: ["WORKER", "SYSTEM"] },
    { to: "FAILED", actors: ["WORKER", "SYSTEM"] },
  ],
  FAILED: [{ to: "DRAFT", actors: ["USER"] }],
  SENT: [],
  REJECTED: [],
};

export interface OutreachTransitionRequest {
  readonly from: OutreachStatus;
  readonly to: OutreachStatus;
  readonly channel: OutreachChannel;
  readonly actor: OutreachActor;
}

export function canTransitionOutreach(req: OutreachTransitionRequest): boolean {
  // LinkedIn is draft-only: the worker never sends it.
  if (req.to === "SENDING" && req.channel === "LINKEDIN") {
    return false;
  }
  return RULES[req.from].some((rule) => rule.to === req.to && rule.actors.includes(req.actor));
}

export function assertOutreachTransition(req: OutreachTransitionRequest): void {
  if (!canTransitionOutreach(req)) {
    throw new OutreachTransitionError(
      "ILLEGAL_TRANSITION",
      `Outreach transition ${req.from} -> ${req.to} is not allowed for ${req.actor} on ${req.channel}`,
    );
  }
}

/** Columns that change on a transition. Pure; the DB layer applies it with a compare-and-swap. */
export interface OutreachPatch {
  status: OutreachStatus;
  approvedAt?: Date | null;
  approvedVersion?: number | null;
  sendingStartedAt?: Date | null;
  sentAt?: Date | null;
  failureReason?: string | null;
}

export interface BuildOutreachPatchInput {
  readonly to: OutreachStatus;
  readonly now: Date;
  /** The draft's current content_version (what an approval binds to). */
  readonly contentVersion: number;
  /** Required when `to` is FAILED. Must not contain message text. */
  readonly failureReason?: string;
}

export function buildOutreachPatch(input: BuildOutreachPatchInput): OutreachPatch {
  switch (input.to) {
    case "APPROVED":
      return {
        status: "APPROVED",
        approvedAt: input.now,
        approvedVersion: input.contentVersion,
        failureReason: null,
      };
    case "DRAFT":
      return {
        status: "DRAFT",
        approvedAt: null,
        approvedVersion: null,
        sendingStartedAt: null,
        sentAt: null,
        failureReason: null,
      };
    case "REJECTED":
      return { status: "REJECTED", approvedAt: null, approvedVersion: null };
    case "SENDING":
      return { status: "SENDING", sendingStartedAt: input.now };
    case "SENT":
      return { status: "SENT", sentAt: input.now, sendingStartedAt: null };
    case "FAILED": {
      const reason = input.failureReason?.trim();
      if (!reason) {
        throw new OutreachTransitionError("INVALID_CONTENT", "A failure reason is required for FAILED");
      }
      return { status: "FAILED", failureReason: reason.slice(0, 500), sendingStartedAt: null };
    }
    default: {
      const unreachable: never = input.to;
      throw new Error(`Unhandled outreach status: ${String(unreachable)}`);
    }
  }
}

/** The text that goes out: the user's edit when present, otherwise the generated message. */
export function effectiveMessage(draft: {
  readonly editedMessage: string | null;
  readonly generatedMessage: string;
}): string {
  return draft.editedMessage ?? draft.generatedMessage;
}
