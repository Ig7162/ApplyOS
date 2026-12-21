/** What we learn about a runner container that did not become healthy. Never contains more than a short, redacted log tail. */
export interface RunnerDiagnostics {
  status: string;
  exitCode: number | null;
  oomKilled: boolean;
  logTail: string;
}

export const UNKNOWN_DIAGNOSTICS: RunnerDiagnostics = { status: "unknown", exitCode: null, oomKilled: false, logTail: "" };

export const LOG_TAIL_MAX_CHARS = 1200;
export const FAILURE_REASON_MAX_CHARS = 1500;

/** Statuses in which the container will never answer a health check. */
const DEAD_STATUSES: ReadonlySet<string> = new Set(["exited", "dead", "removing"]);

export const isContainerGone = (status: string): boolean => DEAD_STATUSES.has(status);

const ANSI_ESCAPE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
/** Anything that looks like a runner secret or token: 32+ hex / base64url characters in a row. */
const SECRET_LIKE = /[A-Za-z0-9_-]{32,}/g;

export function redactSecrets(text: string): string {
  return text.replace(SECRET_LIKE, "[redacted]");
}

/**
 * Splits Docker's multiplexed (non-TTY) log stream: each frame is an 8-byte header (stream type, three zero bytes,
 * big-endian payload length) followed by the payload. A TTY container sends raw text without headers, which is
 * detected by the first header not looking like one.
 */
export function demuxDockerLogs(buf: Buffer): string {
  const looksMultiplexed = buf.length >= 8 && buf[0] !== undefined && buf[0] <= 2 && buf[1] === 0 && buf[2] === 0 && buf[3] === 0;
  if (!looksMultiplexed) return buf.toString("utf8");
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= buf.length) {
    const size = buf.readUInt32BE(offset + 4);
    const start = offset + 8;
    // A truncated last frame still yields whatever payload arrived.
    parts.push(buf.subarray(start, Math.min(start + size, buf.length)));
    offset = start + size;
  }
  return Buffer.concat(parts).toString("utf8");
}

/** Demultiplexed log text -> safe tail: redacted first (so a cut never leaves part of a token), then truncated, controls collapsed. */
export function sanitizeLogTail(raw: string): string {
  const redacted = redactSecrets(raw.replace(ANSI_ESCAPE, "").replace(/\r\n?/g, "\n"));
  const tail = redacted.length > LOG_TAIL_MAX_CHARS ? redacted.slice(-LOG_TAIL_MAX_CHARS) : redacted;
  return tail.replace(CONTROL_CHARS, " ").trim();
}

/** One line: `container status=exited exitCode=1 oom=false; logs: a | b`. */
export function formatRunnerDiagnostics(d: RunnerDiagnostics): string {
  const state = `container status=${d.status} exitCode=${d.exitCode === null ? "unknown" : String(d.exitCode)} oom=${String(d.oomKilled)}`;
  const logs = d.logTail.length > 0 ? `; logs: ${d.logTail}` : "; logs: (none)";
  return `${state}${logs}`;
}

/** Single-line, redacted, capped failure reason. */
export function toSingleLineReason(text: string, maxChars: number = FAILURE_REASON_MAX_CHARS): string {
  const oneLine = redactSecrets(text.replace(CONTROL_CHARS, " ").replace(/\s*\n\s*/g, " | "));
  return oneLine.length > maxChars ? `${oneLine.slice(0, maxChars - 1)}…` : oneLine;
}
