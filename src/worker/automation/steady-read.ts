/**
 * A redirect or an app swapping its screen can replace the page under a read. `steadyRead` waits for it to settle and
 * reads again (each reader installs its own page shims, so they come back with it). READS ONLY: never wrap anything
 * that types, ticks, clicks, uploads or submits — after a swap, the caller looks at the new page and decides again.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { boundedWait } from "./greenhouse/settle";
import type { PageLike } from "./types";

// The last two: a new document arrived between installing the in-page helpers and calling a reader that needs them.
const CONTEXT_LOST =
  /execution context was destroyed|cannot find context|context with specified id|frame (was|has been) detached|page is navigating|because of a navigation|__name is not defined|cannot read properties of undefined \(reading '(all|first|up|closest|nodes|byId|host)'\)/i;
const NAV_ABORTED = /net::ERR_ABORTED|NS_BINDING_ABORTED|interrupted by another navigation/i;

export function pageMoveCode(message: string): "CONTEXT_LOST" | "NAV_ABORTED" | null {
  if (CONTEXT_LOST.test(message)) return "CONTEXT_LOST";
  return NAV_ABORTED.test(message) ? "NAV_ABORTED" : null;
}

/** The page was replaced under a read or a click. */
export const isPageMoved = (e: unknown): boolean => e instanceof Error && pageMoveCode(e.message) !== null;

/** For a click that may navigate: losing the page to it is not a failure. The caller's re-scan says what happened. */
export function movedIsDone(e: unknown): void {
  if (!isPageMoved(e)) throw e;
}

const signals = new WeakMap<PageLike, AbortSignal>();
/** The run's signal for every read of this page, so a cancelled run does not sit out a settle. */
export function bindReadSignal(page: PageLike, signal: AbortSignal): void {
  signals.set(page, signal);
}

/** A read made inside another is retried by the outer one only, so tries never multiply. */
const inside = new AsyncLocalStorage<true>();

async function settle(page: PageLike, signal: AbortSignal | undefined): Promise<void> {
  const wait = async () => {
    await boundedWait(() => page.waitForLoadState("domcontentloaded"), 5_000);
    await boundedWait(() => page.waitForLoadState("load"), 5_000);
    await boundedWait(() => page.waitForLoadState("networkidle"), 3_000);
    await new Promise<void>((r) => setTimeout(r, 300));
  };
  if (!signal) return wait();
  signal.throwIfAborted();
  let stop = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  try {
    await Promise.race([wait(), aborted]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export interface SteadyOptions {
  attempts?: number;
  signal?: AbortSignal;
  settle?: () => Promise<void>;
}

export async function steadyRead<T>(page: PageLike, read: () => Promise<T>, o: SteadyOptions = {}): Promise<T> {
  if (inside.getStore()) return read();
  const signal = o.signal ?? signals.get(page);
  for (let attempt = 1; ; attempt++) {
    try {
      return await inside.run(true, read);
    } catch (e) {
      signal?.throwIfAborted();
      if (attempt >= (o.attempts ?? 3) || !isPageMoved(e)) throw e;
      await (o.settle ? o.settle() : settle(page, signal));
    }
  }
}
