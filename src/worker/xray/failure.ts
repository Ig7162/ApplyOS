/**
 * Why a look failed, as a short code that is safe to log. The error's message and the URL are never passed on: both can
 * quote page content or a job link's tokens.
 */
import { pageMoveCode } from "../automation/steady-read";

export type LookStage = "start" | "health" | "connect" | "open" | "read";

export function failureClass(e: unknown): string {
  const status = (e as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status === "number") return `DOCKER_${status}`;
  const message = e instanceof Error ? e.message : "";
  const moved = pageMoveCode(message);
  if (moved) return moved;
  if (/target (page, context or browser )?(has been )?closed|browser has been closed|target closed/i.test(message)) return "TARGET_CLOSED";
  if ((e instanceof Error && e.name === "TimeoutError") || /timeout|timed out/i.test(message)) return "TIMEOUT";
  if (/net::ERR_|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH/.test(message)) return "NETWORK";
  return "OTHER";
}
