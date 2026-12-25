/**
 * Why a look failed, as a short code that is safe to log. The error's message and the URL are never passed on: both can
 * quote page content or a job link's tokens.
 */
export type LookStage = "start" | "health" | "connect" | "open" | "read";

// The last two: a new document arrived between installing the in-page helpers and calling a reader that needs them.
const CONTEXT_LOST =
  /execution context was destroyed|cannot find context|context with specified id|frame (was|has been) detached|page is navigating|because of a navigation|__name is not defined|cannot read properties of undefined \(reading '(all|first|up|closest|nodes|byId|host)'\)/i;
const NAV_ABORTED = /net::ERR_ABORTED|NS_BINDING_ABORTED|interrupted by another navigation/i;

export function failureClass(e: unknown): string {
  const status = (e as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === "number") return `DOCKER_${status}`;
  const message = e instanceof Error ? e.message : "";
  if (CONTEXT_LOST.test(message)) return "CONTEXT_LOST";
  if (NAV_ABORTED.test(message)) return "NAV_ABORTED";
  if (/target (page, context or browser )?(has been )?closed|browser has been closed|target closed/i.test(message)) return "TARGET_CLOSED";
  if ((e instanceof Error && e.name === "TimeoutError") || /timeout|timed out/i.test(message)) return "TIMEOUT";
  if (/net::ERR_|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH/.test(message)) return "NETWORK";
  return "OTHER";
}

/** The page was replaced under a read: reading again, once it has settled, is safe. */
export function isPageMoved(e: unknown): boolean {
  const code = failureClass(e);
  return code === "CONTEXT_LOST" || code === "NAV_ABORTED";
}
