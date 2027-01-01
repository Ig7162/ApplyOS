/** Wording and limits for discarding, undoing and retrying several applications at once. Pure. */
export const UNDO_DISCARD_MINUTES = 10;
export const BULK_LIMIT = 200;
/** The form the rows' tick boxes belong to. Here, not in the client component: a server component reads it too. */
export const BULK_FORM_ID = "bulk-applications";

export const undoCutoff = (now: Date): Date => new Date(now.getTime() - UNDO_DISCARD_MINUTES * 60_000);

const apps = (n: number) => `${n} ${n === 1 ? "application" : "applications"}`;

export interface BulkDiscardResult {
  discarded: number;
  /** Not saved forms, or ones that may have been sent. */
  skipped: number;
}

export function discardMessage({ discarded, skipped }: BulkDiscardResult): string {
  const parts = [`Discarded ${apps(discarded)}.`];
  if (discarded > 0) parts.push(`You can undo for ${UNDO_DISCARD_MINUTES} minutes.`);
  if (skipped > 0) parts.push(`${skipped} left alone: only saved forms that were not sent can be discarded.`);
  return parts.join(" ");
}

export interface BulkRetryCounts {
  retried: number;
  /** May already have been sent: each needs its own "I checked" tick. */
  maybeSent: number;
  /** Not failed, or not yours any more. */
  skipped: number;
  /** Left out by today's run limit. */
  capped: number;
}

export function retryMessage({ retried, maybeSent, skipped, capped }: BulkRetryCounts, dailyLimit: string | null): string {
  const parts = [`Queued ${apps(retried)} again.`];
  if (maybeSent > 0) parts.push(`${maybeSent} may already have been sent: check your email, then retry each one by itself.`);
  if (skipped > 0) parts.push(`${skipped} left alone: only failed ones can be retried.`);
  if (capped > 0 && dailyLimit) parts.push(`${capped} not queued. ${dailyLimit}`);
  return parts.join(" ");
}
