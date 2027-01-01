/**
 * The verification inbox during a run: is it usable, one look per handoff, and the watch that runs beside the human wait.
 * Logs `mail.lookup {outcome, ms, checked}` and nothing else.
 */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { getMailConnection, readMailCredentials, setMailStatus } from "@/db/mail-connections";
import { MAIL_WORDS, mailSite, siteRefusal, type MailSecret, type MailWant, type SiteRefusal } from "@/domain/verification-mail";
import { usableVaultKeyring, type VaultKeyring } from "@/lib/workday-crypto";
import { lookInInbox, type LookupOutcome, type MailConnect } from "../mail/lookup";

/** Codes, and links, handed to one run at most. */
export const MAX_SECRETS_PER_RUN = 2;

export interface MailRequest {
  want: MailWant;
  pageUrl: string;
  /** When the site was last asked to send it. */
  requestedAt?: number | undefined;
  /** The account's creation time: look back for its verification link (Workday only). */
  since?: number | undefined;
}

export type MailSkip = SiteRefusal | "limit";

/** What the handoff says when the inbox is not asked, or its look found nothing to use. */
export const SKIP_WORDS: Record<MailSkip, string> = {
  bad_address: MAIL_WORDS.neverSite, never_site: MAIL_WORDS.neverSite, no_employer_name: MAIL_WORDS.noEmployer, limit: MAIL_WORDS.limit,
};

export interface Looked {
  outcome: LookupOutcome;
  secret?: MailSecret;
  /** A new message from the site's own sender was there and was not used. */
  refused?: boolean;
}

export const gaveUpWords = (r: Looked): string =>
  r.outcome === "AMBIGUOUS" ? MAIL_WORDS.ambiguous
  : r.outcome === "AUTH_FAILED" ? MAIL_WORDS.authFailed
  : r.outcome === "ERROR" ? MAIL_WORDS.unreachable
  : r.refused ? MAIL_WORDS.refused
  : MAIL_WORDS.notFound;

export interface Inbox {
  /** Why this request is not looked for at all (the site, the limits). Null: it is. */
  skips(request: MailRequest): MailSkip | null;
  search(request: MailRequest, signal: AbortSignal): Promise<Looked>;
}

export interface RunMail {
  /** Null = off, not connected, or unreadable: the run behaves as if there were no inbox. Never connects. */
  open(userId: string, company: string | null): Promise<Inbox | null>;
}

export function createRunMail(d: {
  db: Db;
  connect: MailConnect;
  log: Logger;
  keyring?: () => VaultKeyring | null;
  timeoutMs?: number;
  pollMs?: number;
}): RunMail {
  const usable = async (userId: string) => {
    const credentials = await readMailCredentials(d.db, userId, (d.keyring ?? usableVaultKeyring)());
    // A password Google refused is not tried again until the user tests it.
    return credentials?.enabled && credentials.status !== "AUTH_FAILED" ? credentials : null;
  };
  return {
    async open(userId, company) {
      if (!(await usable(userId))) {
        // Said for a connected inbox only: why this run behaves as if there were none.
        const row = await getMailConnection(d.db, userId);
        if (row) d.log.info({ why: !row.enabled ? "switched_off" : row.status === "AUTH_FAILED" ? "password_refused" : "password_unreadable" }, "mail.off");
        return null;
      }
      const used = new Set<string>();
      const given = { CODE: 0, LINK: 0 };
      const skips = (request: MailRequest): MailSkip | null =>
        siteRefusal(request.pageUrl, company) ??
        (given.CODE >= MAX_SECRETS_PER_RUN || (request.want !== "CODE" && given.LINK >= MAX_SECRETS_PER_RUN) ? "limit" : null);
      return {
        skips,
        async search(request, signal) {
          const site = mailSite(request.pageUrl, company);
          // Read again: the user may have switched it off since the run started.
          const credentials = skips(request) === null ? await usable(userId) : null;
          if (!site || !credentials) return { outcome: "NOT_FOUND" };
          const started = Date.now();
          const result = await lookInInbox({
            connect: d.connect, credentials, site, want: request.want, requestedAt: request.requestedAt, signal, used,
            ...(request.since !== undefined && site.ats === "Workday" && request.want === "LINK_OR_CODE" ? { since: request.since } : {}),
            ...(d.timeoutMs !== undefined ? { timeoutMs: d.timeoutMs } : {}),
            ...(d.pollMs !== undefined ? { pollMs: d.pollMs } : {}),
          });
          d.log.info({ outcome: result.outcome, ms: Date.now() - started, checked: result.checked, ...(result.refused ? { refused: result.refused } : {}) }, "mail.lookup");
          const status = result.outcome === "AUTH_FAILED" || result.outcome === "ERROR" ? result.outcome : result.outcome === "STOPPED" ? null : "OK";
          if (status) {
            await setMailStatus(d.db, userId, status, { used: result.outcome === "FOUND" }).catch(() => d.log.warn("could not record the inbox status"));
          }
          if (result.secret) {
            used.add(result.secret.value);
            given[result.secret.kind] += 1;
          }
          const refused = Object.keys(result.refused ?? {}).some((why) => why !== "too_old" && why !== "sender");
          return { outcome: result.outcome, ...(result.secret ? { secret: result.secret } : {}), ...(refused ? { refused } : {}) };
        },
      };
    },
  };
}

export interface InboxWatch {
  /** Still looking: the wait is not parked meanwhile. */
  searching(): boolean;
  /** True once a secret has been handed to the filler: the wait is over. */
  found(): Promise<boolean>;
  stop(): void;
}

/** Looks while the run waits. The user always goes first: typing on the form or in the live view stops the look. */
export function watchInbox(d: {
  inbox: Inbox;
  /** `nothing`: a look back found nothing, and the run acts on that. */
  request: MailRequest & { give(secret: MailSecret): void; nothing?(): void };
  signal: AbortSignal;
  userBusy: () => Promise<boolean>;
  /** Looked and has nothing to give: tell the user why. Not called when the user stopped it. */
  gaveUp: (result: Looked) => Promise<void>;
  /** The user took the page: said once, so "Checking your email" does not stand. */
  yielded?: () => Promise<void>;
}): InboxWatch {
  const controller = new AbortController();
  const { give, nothing, ...request } = d.request;
  let searching = true;
  let settled = false;
  let result: Looked | undefined;
  void d.inbox
    .search(request, AbortSignal.any([d.signal, controller.signal]))
    .catch(() => ({ outcome: "ERROR" as const }))
    .then((r) => {
      result = r;
    });
  const stop = () => {
    searching = false;
    settled = true;
    result = undefined;
    controller.abort();
  };
  return {
    searching: () => searching,
    async found() {
      if (settled) return false;
      if (await d.userBusy()) {
        stop();
        await d.yielded?.();
        return false;
      }
      if (!result) return false;
      const looked = result;
      const { secret } = looked;
      searching = false;
      settled = true;
      result = undefined;
      if (secret) {
        give(secret);
        return true;
      }
      if (nothing && request.since !== undefined && looked.outcome === "NOT_FOUND") {
        nothing();
        return true;
      }
      await d.gaveUp(looked);
      return false;
    },
    stop,
  };
}
