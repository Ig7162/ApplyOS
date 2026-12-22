/** How long in-flight work gets to wind down after SIGTERM before the process exits anyway. */
export const SHUTDOWN_CAP_MS = 10_000;

/** Waits for every closer, but never longer than `capMs`. False when the cap was hit. */
export async function closeWithin(closers: Array<Promise<unknown> | undefined>, capMs = SHUTDOWN_CAP_MS): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const capped = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), capMs);
  });
  try {
    return await Promise.race([Promise.allSettled(closers).then(() => true as const), capped]);
  } finally {
    clearTimeout(timer);
  }
}
