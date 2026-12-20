import { eq } from "drizzle-orm";
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { claimOutreachForSending, completeOutreachSend, failOutreachSend } from "@/db/outreach-transitions";
import { users } from "@/db/schema";
import { effectiveMessage, OutreachTransitionError } from "@/domain/outreach-status";
import { outreachSendPayload } from "@/queue/payloads";
import { describeMailError } from "../mail/describe-error";
import type { Mailer } from "../mail/mailer";

export type OutreachSendResult = "SENT" | "SKIPPED" | "FAILED";

export interface OutreachSendDeps {
  db: Db;
  mailer: Mailer;
  log: Logger;
  fromAddress: string;
  bccSelf: boolean;
}

/** Same id for the same (draft, version): if a send ever repeats, mailbox providers drop the duplicate. */
export function outreachMessageId(draftId: string, version: number, fromAddress: string): string {
  const domain = fromAddress.slice(fromAddress.lastIndexOf("@") + 1) || "applyos.local";
  return `<${draftId}.v${version}@${domain}>`;
}

/** The user's name is free text from signup, so strip control characters and cap it before it reaches a header. */
export function senderDisplayName(name: string | null, email: string): string {
  const cleaned = (name ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return cleaned || email.slice(0, email.indexOf("@")) || "ApplyOS user";
}

/**
 * Sends one approved email. Safety order matters:
 *  1. Claim APPROVED -> SENDING in the database FIRST, for the exact version the job was queued for. If the user
 *     edited, rejected or sent it manually in the meantime the claim fails and nothing goes out.
 *  2. Only then talk to the mail server.
 *  3. Record the outcome. A crash after step 2 leaves SENDING, which the reaper fails as "delivery unknown".
 * A send is never retried automatically, because a retry after an unknown outcome could deliver twice.
 * Never log the draft, addresses or message text: only the draft id and short codes.
 */
export async function processOutreachSend(job: { data: unknown }, d: OutreachSendDeps): Promise<OutreachSendResult> {
  const { draftId, version } = outreachSendPayload.parse(job.data);

  let draft;
  try {
    draft = await claimOutreachForSending(d.db, draftId, version);
  } catch (err) {
    if (err instanceof OutreachTransitionError) {
      d.log.info({ draftId, code: err.code }, "outreach send skipped");
      return "SKIPPED";
    }
    throw err; // e.g. database down before the claim: nothing was sent, the reaper will re-enqueue
  }

  try {
    const [sender] = await d.db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, draft.userId))
      .limit(1);
    if (!sender) throw new Error("sender account missing");
    if (!draft.recruiterEmail || !draft.subject) throw new Error("draft is not deliverable");

    await d.mailer.send({
      from: { name: senderDisplayName(sender.name, sender.email), address: d.fromAddress },
      replyTo: sender.email,
      to: draft.recruiterEmail,
      ...(d.bccSelf ? { bcc: sender.email } : {}),
      subject: draft.subject,
      text: effectiveMessage(draft),
      messageId: outreachMessageId(draft.id, draft.contentVersion, d.fromAddress),
    });
  } catch (err) {
    const reason = describeMailError(err);
    d.log.error({ draftId, reason }, "outreach send failed");
    await failOutreachSend(d.db, draftId, reason);
    return "FAILED";
  }

  try {
    await completeOutreachSend(d.db, draftId);
  } catch (err) {
    // Delivered but not recorded. It stays SENDING and the reaper fails it as "delivery unknown" so the user checks.
    d.log.error({ draftId, err }, "outreach sent but could not be recorded");
    throw err;
  }
  d.log.info({ draftId, version }, "outreach sent");
  return "SENT";
}
