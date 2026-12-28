import { isTransientNavError } from "@/domain/network-errors";
import type { AutomationLog, PageLike } from "./types";

export interface GotoRetryOptions {
  attempts?: number;
  /** Wait before attempt 2, 3, ... (the last value repeats). */
  backoffMs?: readonly number[];
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  log?: AutomationLog;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * page.goto that retries ONLY transient network errors (proxy/DNS/connection hiccups, navigation timeouts).
 * Any other error is thrown at once. After the last attempt the original error is thrown so callers can classify it.
 * After a navigation TIMEOUT the next attempts wait only for the document: a tracker or image that never finishes
 * loading must not read as "couldn't reach the site" (the fillers settle the page afterwards, bounded).
 * Navigation is a GET: retrying it can never submit anything.
 */
export async function gotoWithRetry(page: Pick<PageLike, "goto">, url: string, opts: GotoRetryOptions = {}): Promise<void> {
  const attempts = Math.max(1, opts.attempts ?? 3);
  const backoff = opts.backoffMs ?? [2000, 5000];
  const sleep = opts.sleep ?? defaultSleep;
  let documentOnly = false;
  for (let i = 1; ; i++) {
    opts.signal?.throwIfAborted();
    try {
      await (documentOnly ? page.goto(url, { waitUntil: "domcontentloaded" }) : page.goto(url));
      return;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (i >= attempts || !isTransientNavError(message)) throw e;
      documentOnly ||= !message.includes("net::");
      // Only the error's code, never the URL (job links can carry personal tokens).
      opts.log?.("navigation.retry", { attempt: i, of: attempts, code: /net::(ERR_[A-Z_]+)/.exec(message)?.[1] ?? "TIMEOUT" });
      await sleep(backoff[Math.min(i - 1, backoff.length - 1)] ?? 0);
    }
  }
}
