/**
 * One bounded look through the inbox while a run waits for an emailed code or link. Nothing here logs, stores or throws
 * anything taken from a message: the caller gets an outcome code and, in memory, the secret.
 */
import { accountMailSubject, gmailQuery, judgeMail, senderAllowed, VERIFICATION_LOOKBACK_MS, type MailBody, type MailHead, type MailRead, type MailRefusal, type MailSecret, type MailSite, type MailWant } from "@/domain/verification-mail";

export interface MailCredentials {
  address: string;
  password: string;
}

/** A read-only view of INBOX. Implemented by imap.ts; tests use a fake. */
export interface MailSession {
  /** UIDs matching Gmail's own search syntax. */
  search(query: string): Promise<number[]>;
  /** Envelope and headers only. */
  heads(uids: readonly number[]): Promise<MailHead[]>;
  body(uid: number): Promise<MailBody>;
  close(): Promise<void>;
}

export type MailConnect = (credentials: MailCredentials, signal: AbortSignal) => Promise<MailSession>;

/** The only way an error leaves the mail client: a code. Library errors can quote the password. */
export class MailError extends Error {
  constructor(readonly code: "AUTH_FAILED" | "ERROR") {
    super(`mail: ${code}`);
    this.name = "MailError";
  }
}

export type LookupOutcome = "FOUND" | "NOT_FOUND" | "AMBIGUOUS" | "STOPPED" | "AUTH_FAILED" | "ERROR";
export interface LookupResult {
  outcome: LookupOutcome;
  secret?: MailSecret;
  /** Messages whose envelope was looked at. */
  checked: number;
  /** How many of them gave nothing, by reason. Never anything from a message. */
  refused?: Partial<Record<MailRefusal | "too_old", number>>;
}

/** How far before the wait began a message may have arrived. */
export const BEFORE_WAIT_MS = 2 * 60_000;
/** Clock difference allowed between this computer and Gmail when the request time is known. */
export const CLOCK_SLACK_MS = 60_000;
export const LOOKUP_TIMEOUT_MS = 4 * 60_000;
export const LOOKUP_POLL_MS = 7000;

export interface LookupInput {
  connect: MailConnect;
  credentials: MailCredentials;
  site: MailSite;
  want: MailWant;
  /** When the site was last asked to send it. */
  requestedAt?: number | undefined;
  /**
   * Looking back for the verification of an account made at this time (never past 14 days): one pass, a link only.
   */
  since?: number | undefined;
  signal: AbortSignal;
  /** Secrets already handed out in this run: never given twice. */
  used?: ReadonlySet<string>;
  timeoutMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

export async function lookInInbox(i: LookupInput): Promise<LookupResult> {
  const now = i.now ?? Date.now;
  const sleep = i.sleep ?? abortableSleep;
  const started = now();
  const back = i.since !== undefined;
  const notBefore = i.since !== undefined
    ? Math.max(i.since - CLOCK_SLACK_MS, started - VERIFICATION_LOOKBACK_MS)
    : Math.max(started - BEFORE_WAIT_MS, i.requestedAt === undefined ? 0 : i.requestedAt - CLOCK_SLACK_MS);
  // Looking back, what is not there now will not appear: no waiting.
  const deadline = back ? started : started + (i.timeoutMs ?? LOOKUP_TIMEOUT_MS);
  const seen = new Set<number>();
  /** Messages from the right sender, with what each holds. Bodies are not kept. */
  const read: Array<{ date: number; uid: number; result: MailRead }> = [];
  const refused: NonNullable<LookupResult["refused"]> = {};
  const refuse = (why: MailRefusal | "too_old") => void (refused[why] = (refused[why] ?? 0) + 1);
  const done = (outcome: LookupOutcome, secret?: MailSecret): LookupResult => ({
    outcome, checked: seen.size, ...(secret ? { secret } : {}), ...(Object.keys(refused).length > 0 ? { refused } : {}),
  });

  let session: MailSession | undefined;
  // A stopped look must not sit in a network call.
  const stop = () => void session?.close().catch(() => {});
  i.signal.addEventListener("abort", stop, { once: true });
  try {
    session = await i.connect(i.credentials, i.signal);
    for (;;) {
      if (i.signal.aborted) return done("STOPPED");
      const fresh = (await session.search(gmailQuery(i.site, notBefore))).filter((uid) => !seen.has(uid));
      if (fresh.length > 0) {
        for (const head of await session.heads(fresh)) {
          seen.add(head.uid);
          if (head.date.getTime() < notBefore) {
            refuse("too_old");
            continue;
          }
          if (!senderAllowed(head, i.site)) {
            refuse("sender");
            continue;
          }
          if (back && !accountMailSubject(head.subject)) {
            refuse("not_account_verification");
            continue;
          }
          const result = judgeMail(head, await session.body(head.uid), i.site, i.want, back);
          if (typeof result === "string") refuse(result);
          else read.push({ date: head.date.getTime(), uid: head.uid, result });
        }
      }
      if (i.signal.aborted) return done("STOPPED");
      // The newest one wins. An older one is never fallen back to.
      const newest = [...read].sort((a, b) => b.date - a.date || b.uid - a.uid)[0];
      if (newest?.result.kind === "AMBIGUOUS") return done("AMBIGUOUS");
      if (newest?.result.kind === "FOUND" && !i.used?.has(newest.result.secret.value)) return done("FOUND", newest.result.secret);
      if (now() >= deadline) return done("NOT_FOUND");
      await sleep(i.pollMs ?? LOOKUP_POLL_MS, i.signal);
    }
  } catch (e) {
    if (i.signal.aborted) return done("STOPPED");
    return done(e instanceof MailError ? e.code : "ERROR");
  } finally {
    i.signal.removeEventListener("abort", stop);
    await session?.close().catch(() => {});
  }
}
