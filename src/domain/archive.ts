/**
 * A saved application nobody has come back to is set aside: out of the waiting lists and counts until restored. It is
 * worked out when read, never written, so nothing is lost and one touch brings it back. Pure.
 */
export const ARCHIVE_AFTER_DAYS = 14;

const DAY_MS = 24 * 60 * 60_000;

/** Last activity older than this is archived. */
export const archiveCutoff = (now: Date): Date => new Date(now.getTime() - ARCHIVE_AFTER_DAYS * DAY_MS);

export interface ArchiveFacts {
  /** When it was saved for the user. */
  preparedAt: Date;
  /** The last time the user looked at or worked on it. */
  activeAt: Date | null;
  /** A Submit press is on record: it may have been sent, so it is never put away. */
  sent: boolean;
}

export function isArchived({ preparedAt, activeAt, sent }: ArchiveFacts, now: Date): boolean {
  return !sent && Math.max(preparedAt.getTime(), activeAt?.getTime() ?? 0) < archiveCutoff(now).getTime();
}
