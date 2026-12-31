import { scrubLabel } from "@/domain/label-safety";

/** Pure: the "Copy diagnostics" text. Everything that goes in is sanitized here; it is meant to be pasted into a chat. */

export const DIAGNOSTICS_MAX_BYTES = 40 * 1024;
export const DIAGNOSTICS_LOG_LINES = 150;
const MAX_LINE_CHARS = 600;

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ISO_TIME_RE = /\b\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?/g;

const SENSITIVE: readonly RegExp[] = [
  /[\w.%+-]+(@|%40)[\w-]+(\.[\w-]+)+/i, // email
  /(?<![\w.])\+?\d{0,3}[\s.-]?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?![\w])/, // phone
  /(?<![\w.])\+\d[\d\s().-]{7,}\d/, // international phone
  /\bbearer\s+\S+/i,
  /\b(set-)?cookie\b\s*["']?\s*[:=]/i,
  /(token|secret|password|passwd|api[_-]?key|authorization|session[_-]?id)\w*["']?\s*[:=]\s*["']?[^\s"',}]{4,}/i,
  /applyos\.token\./i,
  /\beyJ[\w-]{8,}\.[\w-]+\.[\w-]+/, // JWT
  /\b(sk|gsk|pk|rk)[-_][A-Za-z0-9_-]{12,}|\bAIza[\w-]{20,}/, // provider keys
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]*:[^\s/@]*@/i, // URL with credentials
  /[A-Za-z0-9_+=-]{32,}/, // long random-looking strings
];

/** True when a line looks like it holds a token, cookie, email or phone number. Ids and timestamps do not count. */
export function isSensitive(line: string): boolean {
  const probe = line.replace(UUID_RE, "id").replace(ISO_TIME_RE, "time");
  return SENSITIVE.some((re) => re.test(probe));
}

/** The line, capped, or null when it must be dropped whole. */
export function sanitizeLine(line: string): string | null {
  const oneLine = line.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  if (!oneLine || isSensitive(oneLine)) return null;
  return oneLine.length > MAX_LINE_CHARS ? `${oneLine.slice(0, MAX_LINE_CHARS)}…` : oneLine;
}

/** Log fields that describe what happened. Anything else (values, error messages) is left out. */
const LOG_KEYS = [
  "event", "label", "kind", "outcome", "code", "reason", "stage", "step", "provider", "required", "n", "page_state", "clicked",
  "count", "found", "settled", "status", "attempt", "tries", "maxTries", "action", "to", "errName", "ats", "matches", "disabled", "texts", "checked", "mismatched", "widget", "unreliable", "optionsSeen", "trail", "waitedMs", "coverage", "questions", "proven", "unproven", "ms", "cause",
] as const;

const scalar = (v: unknown): string | null =>
  typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null;

/** One pino JSON line of this application -> short safe text; null for other applications, non-JSON or sensitive lines. */
export function formatLogLine(raw: string, applicationId: string): string | null {
  const start = raw.indexOf("{");
  if (start < 0 || !raw.includes(applicationId)) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(raw.slice(start));
  } catch {
    return null; // a partial or non-JSON line cannot be filtered by field, so it is left out
  }
  if (typeof entry !== "object" || entry === null) return null;
  const e = entry as Record<string, unknown>;
  if (e.applicationId !== applicationId) return null;
  const time = typeof e.time === "number" ? new Date(e.time).toISOString() : "";
  const level = typeof e.level === "number" ? (e.level >= 50 ? "ERROR" : e.level >= 40 ? "WARN" : "INFO") : "";
  const fields = LOG_KEYS.flatMap((k) => {
    const v = scalar(e[k]);
    return v === null ? [] : [`${k}=${v}`];
  });
  // What a dropdown offered when nothing fitted: the page's own option texts, capped (never the wanted value).
  if (e.outcome === "DEGRADED:NO_OPTION" && Array.isArray(e.optionsSample)) {
    fields.push(`optionsSample=${e.optionsSample.filter((v) => typeof v === "string").slice(0, 6).map((v: string) => v.slice(0, 60)).join(" | ")}`);
  }
  // Which control would not take a click: the page's own wording, scrubbed.
  if ([e.msg, e.event].includes("generic.click_failed") && typeof e.text === "string") fields.push(`text=${scrubLabel(e.text).slice(0, 80)}`);
  const err = typeof e.err === "object" && e.err !== null ? (e.err as Record<string, unknown>) : null;
  const errType = err ? (scalar(err.type) ?? scalar(err.name)) : null;
  if (errType) fields.push(`errType=${errType}`);
  return sanitizeLine([time, level, scalar(e.msg) ?? "", ...fields].filter(Boolean).join(" "));
}

export function filterLogLines(text: string, applicationId: string, limit = DIAGNOSTICS_LOG_LINES): string[] {
  const out: string[] = [];
  for (const raw of text.split("\n")) {
    const line = formatLogLine(raw, applicationId);
    if (line !== null) out.push(line);
  }
  return out.slice(-limit);
}

export interface DiagnosticsInput {
  applicationId: string;
  generatedAt: Date;
  build: string;
  status: string;
  attempt: number;
  failureCode: string | null;
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  events: ReadonlyArray<{ at: Date; from: string | null; to: string; actor: string }>;
  counts: { filled: number; ai: number; needsYou: number; skipped: number } | null;
  /** Labels and outcomes only: there is no field for a value. */
  fields: ReadonlyArray<{ label: string; outcome: string; required: boolean }>;
  /** Null when the ops service or the worker logs could not be read. */
  logLines: readonly string[] | null;
  /** The ops service's code for why the logs could not be read; absent when it did not answer at all. */
  logError?: string;
}

const bytes = (s: string) => new TextEncoder().encode(s).length;
const safe = (s: string) => sanitizeLine(s) ?? "[removed: looked sensitive]";

/** Stays within `maxBytes` by dropping the oldest log lines first. */
export function buildDiagnosticsBundle(input: DiagnosticsInput, maxBytes = DIAGNOSTICS_MAX_BYTES): string {
  const c = input.counts;
  const head = [
    "ApplyOS diagnostics",
    `application: ${input.applicationId}`,
    `generated: ${input.generatedAt.toISOString()}`,
    `worker build: ${safe(input.build)}`,
    `status: ${input.status}  attempt: ${input.attempt}`,
    `failure: ${input.failureCode ?? "none"}${input.failureReason ? ` - ${safe(input.failureReason)}` : ""}`,
    `created: ${input.createdAt.toISOString()}  updated: ${input.updatedAt.toISOString()}`,
    "",
    "history:",
    ...input.events.map((e) => `  ${e.at.toISOString()} ${e.from ?? "-"} -> ${e.to} (${e.actor})`),
    "",
    c ? `run report: ${c.filled} filled, ${c.ai} AI, ${c.needsYou} need you, ${c.skipped} skipped` : "run report: none",
    ...input.fields.map((f) => `  [${f.outcome}]${f.required ? " required" : ""} ${safe(f.label)}`),
    "",
    input.logLines === null ? `worker log: unavailable (${input.logError ?? "is the ops service running?"})` : "worker log:",
  ];
  let text = head.join("\n");
  if (bytes(text) > maxBytes) {
    while (bytes(text) > maxBytes) text = text.slice(0, Math.floor(text.length * 0.9));
    return text;
  }
  const logs = (input.logLines ?? []).map((l) => sanitizeLine(l)).filter((l): l is string => l !== null).slice(-DIAGNOSTICS_LOG_LINES);
  // The newest log lines are the most useful, so they are added from the end until the cap is reached.
  let used = bytes(text);
  const kept: string[] = [];
  for (let i = logs.length - 1; i >= 0; i--) {
    const line = `  ${logs[i] ?? ""}`;
    used += bytes(line) + 1;
    if (used > maxBytes) break;
    kept.unshift(line);
  }
  return [text, ...kept].join("\n");
}
