/** What the web app, the worker and the ops service say to each other over Redis. No secrets or values travel here. */
import { z } from "zod";

/** The ONLY things the ops service can be asked to do. There is no way to pass a command, container name or argument. */
export const OPS_FIX_ACTIONS = [
  "restart_worker",
  "restart_gateway",
  "restart_egress_proxy",
  "restart_docker_proxy",
  "restart_redis",
  "restart_postgres",
  "requeue_stuck",
] as const;
export const opsFixActionSchema = z.enum(OPS_FIX_ACTIONS);
export type OpsFixAction = z.infer<typeof opsFixActionSchema>;

export const opsRequestSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run_checks"), at: z.number() }),
  z.object({ type: z.literal("fix"), action: opsFixActionSchema, at: z.number() }),
  z.object({ type: z.literal("logs"), applicationId: z.string().uuid(), requestId: z.string().uuid(), at: z.number() }),
]);
export type OpsRequest = z.infer<typeof opsRequestSchema>;

export const OPS_REQUESTS_KEY = "applyos:ops:requests";
/** A request older than this is dropped, so nothing queued while ops was down fires later. */
export const OPS_REQUEST_MAX_AGE_MS = 60_000;
export const opsLogsReplyKey = (requestId: string) => `applyos:ops:reply:${requestId}`;
/** `error` is a short code (e.g. NO_WORKER) saying why there are no lines; it is never free text. */
export const opsLogsReplySchema = z.object({ lines: z.array(z.string()), error: z.string().regex(/^[A-Z0-9_]{1,40}$/).optional() });
export type OpsLogsReply = z.infer<typeof opsLogsReplySchema>;

export const OPS_STATUS_KEY = "applyos:ops:status";
export const OPS_STATUS_TTL_S = 180;
export const opsStatusSchema = z.object({
  at: z.number(),
  docker: z.boolean(),
  services: z.array(z.object({ service: z.string(), ok: z.boolean(), detail: z.string(), degraded: z.boolean() })),
  network: z.object({ ok: z.boolean(), summary: z.string() }).nullable(),
  /** null = unknown (Docker unreachable). */
  runnerImage: z.boolean().nullable(),
});
export type OpsStatus = z.infer<typeof opsStatusSchema>;

export const WORKER_STATUS_KEY = "applyos:worker:heartbeat";
export const WORKER_BEAT_MS = 10_000;
export const WORKER_STALE_MS = 90_000;
export const workerStatusSchema = z.object({
  at: z.number(),
  build: z.string(),
  /** Whether a key is configured, never the key. */
  providers: z.object({ groq: z.boolean(), gemini: z.boolean(), openrouter: z.boolean(), ollama: z.boolean() }),
});
export type WorkerStatus = z.infer<typeof workerStatusSchema>;

/** Ops asks the worker to drain before it is restarted; the worker answers with the request id. */
export const WORKER_DRAIN_KEY = "applyos:worker:drain";
export const WORKER_DRAINED_KEY = "applyos:worker:drained";
export const WORKER_DRAIN_TTL_S = 10 * 60;
export const workerDrainRequestSchema = z.object({ id: z.string().uuid(), at: z.number() });
export type WorkerDrainRequest = z.infer<typeof workerDrainRequestSchema>;

/** "on" / "off" from the /system toggle; absent = the AUTO_UPDATE_ENABLED default. */
export const UPDATE_TOGGLE_KEY = "applyos:update:enabled";
export const UPDATE_STATUS_KEY = "applyos:update:status";
export const updateStatusSchema = z.object({
  enabled: z.boolean(),
  lastCheckAt: z.number().nullable(),
  commit: z.string().nullable(),
  lastResult: z.string(),
  /** When an update last changed website code; the website must be restarted if it started before this. */
  websiteRestartSince: z.number().nullable(),
  /** Something an update changed that ops cannot apply itself. */
  manual: z.string().nullable(),
});
export type UpdateStatus = z.infer<typeof updateStatusSchema>;

export function parseStored<T>(schema: z.ZodType<T>, raw: string | null): T | null {
  if (raw === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null; // not ours or truncated: same as absent
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : null;
}
