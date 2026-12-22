/**
 * Settles with `work`, or rejects with the signal's reason as soon as it aborts, whichever is first. Work that finishes
 * after the abort is handed to `onLate` so whatever it produced (a container, a connection) can be released.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal, onLate?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let abandoned = false;
    const onAbort = () => {
      abandoned = true;
      reject(signal.reason);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        if (abandoned) onLate?.(value);
        else resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        // After an abort this rejection is the expected fallout of closing the browser; the caller already has the reason.
        if (!abandoned) reject(error);
      },
    );
  });
}

/** Rejects if `work` has not settled within `ms`, so teardown can never hang on a dead browser or Docker call. */
export async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
