/**
 * Runs `work` for at most `ms`. True only when it finished in time without throwing. A timeout or a rejection (e.g. a
 * Playwright TimeoutError from waitForLoadState) is "not settled", never an error: the caller logs the boolean and goes on.
 * The work promise always has a handler attached, so a late rejection can never become an unhandled one.
 */
export async function boundedWait(work: () => Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const done = work().then(
    () => true,
    () => false,
  );
  try {
    return await Promise.race([done, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
