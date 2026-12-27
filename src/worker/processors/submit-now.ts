/**
 * Handles one SUBMIT_NOW signal while a run waits at the page to review: the user tapped "Submit". Checks it is theirs
 * and current, has `userSubmit` read the form again and press once, and leaves a note on the application saying how it
 * went. Never fails the run, never logs a value.
 */
import { and, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { applicationEvents, applications } from "@/db/schema";
import { SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import { SUBMIT_NOTE_KEY, type SubmitNote } from "@/domain/submit-now";
import { controlInputRecent } from "@/lib/redis";
import type { RunSignal } from "@/queue/signals";
import type { UserSubmitResult } from "../automation/auto-submit";

/** Covers the 10 s quiet period plus the 5 s the gateway's stored time may lag. */
const QUIET_WAIT_MS = 20_000;

export async function submitForUser(d: {
  db: Db;
  redis: Pick<Redis, "get">;
  userId: string;
  applicationId: string;
  attempt: number;
  request: Extract<RunSignal, { kind: "SUBMIT_NOW" }>;
  /** Re-reads the form, then presses. Absent = this handoff cannot be submitted from outside the live view. */
  submit?: () => Promise<UserSubmitResult>;
  log: Logger;
  /** How long a tap waits for the user's own last input to settle (tests shorten it). */
  quietWaitMs?: number;
}): Promise<UserSubmitResult | null> {
  const { db, userId, applicationId, request } = d;
  const errName = (e: unknown) => (e instanceof Error ? e.name : "unknown");
  const note = async (message: string, value: SubmitNote) => {
    // AWAITING_HUMAN -> AWAITING_HUMAN: a note during the wait, not a new handoff.
    await db
      .insert(applicationEvents)
      .values({ applicationId, fromStatus: "AWAITING_HUMAN", toStatus: "AWAITING_HUMAN", actor: "USER", message, metadata: { [SUBMIT_NOTE_KEY]: value } })
      .catch((e: unknown) => d.log.warn({ errName: errName(e) }, "could not record the submit note"));
  };
  if (request.userId !== userId || request.attempt !== d.attempt) {
    d.log.warn({ outcome: "REFUSED" }, "submit.now");
    return null;
  }
  // The tap releases control; input from just before it is waited out (bounded) instead of bouncing the tap.
  const until = Date.now() + (d.quietWaitMs ?? QUIET_WAIT_MS);
  while (Date.now() < until && (await controlInputRecent(d.redis, applicationId))) await new Promise((r) => setTimeout(r, 500));

  const [app] = await db
    .select({ status: applications.status, attempt: applications.attemptCount, reason: applications.humanActionReason })
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
  if (!app || app.status !== "AWAITING_HUMAN" || app.attempt !== d.attempt || app.reason !== "FINAL_REVIEW") {
    d.log.warn({ outcome: "REFUSED" }, "submit.now");
    return null;
  }

  let result: UserSubmitResult;
  if (await controlInputRecent(d.redis, applicationId)) {
    // Someone is typing or clicking in the live view: the human and the bot never drive together.
    result = { kind: "BLOCKED", reasons: ["You're using the live view. Press Submit there, or try again in a moment"] };
  } else if (!d.submit) {
    result = { kind: "BLOCKED", reasons: ["This form can only be submitted from the live view"] };
  } else {
    result = await d.submit();
  }
  d.log.info({ outcome: result.kind }, "submit.now");
  if (result.kind === "BLOCKED") await note(`Not submitted: ${result.reasons.join("; ")}.`, { at: request.at, result: "BLOCKED", reasons: result.reasons });
  if (result.kind === "UNCONFIRMED") {
    const words = result.reason === SECURITY_CODE_MESSAGE ? result.reason : `Submit was pressed but not confirmed: ${result.reason}. Check your email before pressing it again.`;
    await note(words, {
      at: request.at, result: "UNCONFIRMED", reasons: [result.reason],
    });
  }
  return result;
}
