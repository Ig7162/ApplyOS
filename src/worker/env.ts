import { z } from "zod";

const bool = z.enum(["true", "false"]).default("false").transform((v) => v === "true");
const boolDefaultTrue = z.enum(["true", "false"]).default("true").transform((v) => v === "true");

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  RUNNER_IMAGE: z.string().default("applyos-runner:dev"),
  RUNNER_NETWORK: z.string().default("applyos_runners"),
  RUNNER_SECRET_KEY: z.string().min(32),
  RUNNER_SECCOMP_PATH: z.string().default("docker/browser-runner/seccomp-chromium.json"),
  RUNNER_CHROMIUM_NO_SANDBOX: bool,
  MAX_RUNNERS: z.coerce.number().int().positive().default(2),
  RUN_TIMEOUT_MS: z.coerce.number().int().positive().default(15 * 60_000),
  HUMAN_WAIT_TIMEOUT_MS: z.coerce.number().int().positive().default(30 * 60_000),
  RUNNER_MAX_LIFETIME_MS: z.coerce.number().int().positive().default(60 * 60_000),
  /** How long a new runner container gets to answer its health check before the start attempt fails. */
  RUNNER_HEALTH_TIMEOUT_MS: z.coerce.number().int().min(5000).default(60_000),
  WORKER_HOST_ID: z.string().default("local"),
  /** Proxy that every runner browser must use. Required in production; the runner network has no other way out. */
  RUNNER_EGRESS_PROXY: z.string().url().optional(),
  /** Hosts Chromium may reach directly, `;` separated (dev: the fixture site). Must stay empty in production. */
  RUNNER_PROXY_BYPASS: z.string().optional(),

  /** Outreach email. Without MAIL_SMTP_URL the send worker stays off and approved emails wait. Never log this URL: it holds credentials. */
  MAIL_SMTP_URL: z.string().url().optional(),
  /** Sender address. Use a domain you control with SPF/DKIM; replies go to the user via Reply-To. */
  MAIL_FROM_ADDRESS: z.string().email().default("outreach@applyos.local"),
  OUTREACH_SEND_CONCURRENCY: z.coerce.number().int().positive().default(2),
  /** Must match the Next app's OUTREACH_SEND_DELAY_MS; the reaper uses it to spot approved emails that lost their job. */
  OUTREACH_SEND_DELAY_MS: z.coerce.number().int().nonnegative().default(30_000),
  /** A draft stuck in SENDING longer than this is failed as "delivery unknown" (never retried automatically). */
  OUTREACH_SENDING_TIMEOUT_MS: z.coerce.number().int().positive().default(10 * 60_000),
  /** Blind-copy the user on every send so they have a record and can verify delivery. */
  OUTREACH_BCC_SELF: boolDefaultTrue,

  /** Job discovery: the worker reads public company job lists on a schedule. Set false to switch it off. */
  JOB_SYNC_ENABLED: boolDefaultTrue,
  /** How often every company list is read again. */
  JOB_SYNC_INTERVAL_MINUTES: z.coerce.number().int().min(15).default(360),
  /** Pause between company lists (and Workday pages) so the job boards are never hammered. */
  JOB_SYNC_REQUEST_GAP_MS: z.coerce.number().int().nonnegative().default(400),
  JOB_SYNC_MAX_SOURCES_PER_RUN: z.coerce.number().int().positive().default(300),
  /** An open posting not seen for this many days is closed (Workday lists are never complete; dead sources stop reporting). */
  JOB_POSTING_STALE_DAYS: z.coerce.number().int().min(1).default(21),
});

export type WorkerEnv = z.infer<typeof schema>;

/** Production mail must use TLS: smtps://, or smtp:// with ?requireTLS=true. */
export function smtpUrlUsesTls(value: string): boolean {
  const url = new URL(value);
  return url.protocol === "smtps:" || url.searchParams.get("requireTLS") === "true";
}

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  const env = schema.parse(source);
  if (env.NODE_ENV === "production" && env.RUNNER_CHROMIUM_NO_SANDBOX) {
    throw new Error("RUNNER_CHROMIUM_NO_SANDBOX is not allowed in production");
  }
  if (env.NODE_ENV === "production") {
    // The Docker socket is root on the host. In production the worker may only reach it through the filtering proxy.
    const dockerHost = source.DOCKER_HOST ?? "";
    if (!dockerHost.startsWith("tcp://")) {
      throw new Error("In production the worker must reach Docker through the socket proxy: set DOCKER_HOST=tcp://<proxy>:2375");
    }
    if (!env.RUNNER_EGRESS_PROXY) throw new Error("RUNNER_EGRESS_PROXY must be set in production so runner browsers cannot reach private networks");
    if (env.RUNNER_PROXY_BYPASS) throw new Error("RUNNER_PROXY_BYPASS is for local development only and is not allowed in production");
  }
  if (env.NODE_ENV === "production" && env.MAIL_SMTP_URL) {
    if (!source.MAIL_FROM_ADDRESS) throw new Error("MAIL_FROM_ADDRESS must be set in production when MAIL_SMTP_URL is set");
    if (!smtpUrlUsesTls(env.MAIL_SMTP_URL)) throw new Error("MAIL_SMTP_URL must use TLS in production (smtps:// or ?requireTLS=true)");
  }
  return env;
}
