/**
 * The verification inbox during a run: is it usable, one look per handoff, and the watch that runs beside the human wait.
 * Logs `mail.lookup {outcome, ms, checked}` and nothing else.
 */
import type { Logger } from "pino";
import type { Db } from "@/db/application-transitions";
import { readMailCredentials, setMailStatus } from "@/db/mail-connections";
import { mailSite, type MailSecret, type MailWant } from "@/domain/verification-mail";
import { usableVaultKeyring, type VaultKeyring } from "@/lib/workday-crypto";
import { lookInInbox, type LookupOutcome, type MailConnect } from "../mail/lookup";

/** Codes, and links, handed to one run at most. */
export const MAX_SECRETS_PER_RUN = 2;

export interface MailRequest {
  want: MailWant;
  pageUrl: string;
  /** When the site was last asked to send it. */
  requestedAt?: number | undefined;
}

export interface Inbox {
  /** Whether this request could be looked for at all (the site, the limits). */
  covers(request: MailRequest): boolean;
  search(request: MailRequest, signal: AbortSignal): Promise<{ outcome: LookupOutcome; secret?: MailSecret }>;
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
      if (!(await usable(userId))) return null;
      const used = new Set<string>();
      const given = { CODE: 0, LINK: 0 };
      const covers = (request: MailRequest) =>
        mailSite(request.pageUrl, company) !== null &&
        given.CODE < MAX_SECRETS_PER_RUN &&
        (request.want === "CODE" || given.LINK < MAX_SECRETS_PER_RUN);
      return {
        covers,
        async search(request, signal) {
          const site = mailSite(request.pageUrl, company);
          // Read again: the user may have switched it off since the run started.
          const credentials = covers(request) ? await usable(userId) : null;
          if (!site || !credentials) return { outcome: "NOT_FOUND" };
          const started = Date.now();
          const result = await lookInInbox({
            connect: d.connect, credentials, site, want: request.want, requestedAt: request.requestedAt, signal, used,
            ...(d.timeoutMs !== undefined ? { timeoutMs: d.timeoutMs } : {}),
            ...(d.pollMs !== undefined ? { pollMs: d.pollMs } : {}),
          });
          d.log.info({ outcome: result.outcome, ms: Date.now() - started, checked: result.checked }, "mail.lookup");
          const status = result.outcome === "AUTH_FAILED" || result.outcome === "ERROR" ? result.outcome : result.outcome === "STOPPED" ? null : "OK";
          if (status) {
            await setMailStatus(d.db, userId, status, { used: result.outcome === "FOUND" }).catch(() => d.log.warn("could not record the inbox status"));
          }
          if (result.secret) {
            used.add(result.secret.value);
            given[result.secret.kind] += 1;
          }
          return { outcome: result.outcome, ...(result.secret ? { secret: result.secret } : {}) };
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
  request: MailRequest & { give(secret: MailSecret): void };
  signal: AbortSignal;
  userBusy: () => Promise<boolean>;
  /** Looked and found nothing: tell the user. Not called when the user stopped it. */
  gaveUp: () => Promise<void>;
}): InboxWatch {
  const controller = new AbortController();
  const { give, ...request } = d.request;
  let searching = true;
  let settled = false;
  let result: { outcome: LookupOutcome; secret?: MailSecret } | undefined;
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
        return false;
      }
      if (!result) return false;
      const { secret } = result;
      searching = false;
      settled = true;
      result = undefined;
      if (secret) {
        give(secret);
        return true;
      }
      await d.gaveUp();
      return false;
    },
    stop,
  };
}
