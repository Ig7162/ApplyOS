import { DRAIN_MAX_MS, DRAIN_RUNNING_GRACE_MS } from "@/domain/drain-plan";
import { z } from "zod";

const bool = z.enum(["true", "false"]).default("false").transform((v) => v === "true");
const boolDefaultTrue = z.enum(["true", "false"]).default("true").transform((v) => v === "true");

/** docker-compose passes unset variables as empty strings: treat them as unset. */
const blankAsUnset = <T extends z.ZodType>(inner: T) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), inner);
const secret = blankAsUnset(z.string().trim().optional());
const modelName = (fallback: string) => blankAsUnset(z.string().trim().default(fallback));
const positive = (fallback: number) => blankAsUnset(z.coerce.number().int().positive().default(fallback));

const schema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  RUNNER_IMAGE: z.string().default("applyos-runner:dev"),
  RUNNER_NETWORK: z.string().default("applyos_runners"),
  RUNNER_SECRET_KEY: z.string().min(32),
  RUNNER_SECCOMP_PATH: z.string().default("docker/browser-runner/seccomp-chromium.json"),
  RUNNER_CHROMIUM_NO_SANDBOX: bool,
  /** Look-only form reads per user per UTC day (worker/xray). */
  XRAY_DAILY_LIMIT: positive(40),
  /** Hard cap on live runner containers, including runs waiting for the user. Also the run queue's concurrency. */
  MAX_RUNNERS: positive(6),
  /** Runs automating at once (RUNNING). Runs waiting for the user do not count, so queued ones can start meanwhile. */
  MAX_ACTIVE_RUNS: positive(2),
  RUN_TIMEOUT_MS: z.coerce.number().int().positive().default(15 * 60_000),
  /** Drain on restart (domain/drain-plan.ts): how long a running application may go on, and the whole drain. */
  DRAIN_RUNNING_GRACE_MS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().default(DRAIN_RUNNING_GRACE_MS)),
  DRAIN_MAX_MS: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().positive().default(DRAIN_MAX_MS)),
  HUMAN_WAIT_TIMEOUT_MS: z.coerce.number().int().positive().default(30 * 60_000),
  RUNNER_MAX_LIFETIME_MS: z.coerce.number().int().positive().default(60 * 60_000),
  /** How long a new runner container gets to answer its health check before the start attempt fails. */
  RUNNER_HEALTH_TIMEOUT_MS: z.coerce.number().int().min(5000).default(180_000),
  WORKER_HOST_ID: z.string().default("local"),
  /** Set by scripts/apply-patch.sh. The logger stamps it on every line ("dev" when unset). */
  BUILD_ID: blankAsUnset(z.string().trim().optional()),
  /** Key-moment screenshots of a run (personal data, 30-day retention). Off unless set to true. */
  RUN_SNAPSHOTS: bool,
  /** Keep the structure (never values) of fields that could not be filled, for test fixtures. */
  FAILURE_SNAPSHOTS: blankAsUnset(boolDefaultTrue),
  /** Keep sanitized copies of blank forms the look-only visit reads, for replaying in tests. */
  FORM_LIBRARY: blankAsUnset(boolDefaultTrue),
  /** Eyes: ask a vision model (Gemini only, so it needs that key) which element is a control the filler cannot make out. */
  VISION_HELP: blankAsUnset(boolDefaultTrue),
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

  /** Real-time feed: watchlist boards are polled this often (minutes, at least 5). */
  JOB_FEED_ENABLED: boolDefaultTrue,
  JOB_FEED_INTERVAL_MIN: blankAsUnset(z.coerce.number().int().min(5).default(10)),
  /** Most board requests one poll may make; the rest wait for the next poll. */
  FEED_REQUEST_BUDGET: positive(150),
  /** Fit score from which a new posting alerts, and from which it is queued when the user opted in. */
  FEED_ALERT_SCORE: blankAsUnset(z.coerce.number().int().min(0).max(100).default(70)),
  AUTO_QUEUE_SCORE: blankAsUnset(z.coerce.number().int().min(0).max(100).default(80)),
  /** Weekly suggestions of companies from a public new-grad list on GitHub. */
  FEED_DISCOVERY_ENABLED: boolDefaultTrue,
  /** The SimplifyJobs new-grad list: new rows are matched and alerted within minutes. */
  SIMPLIFY_FEED_ENABLED: boolDefaultTrue,
  SIMPLIFY_FEED_INTERVAL_MIN: blankAsUnset(z.coerce.number().int().min(3).default(5)),
  /** The other GitHub new-grad lists (domain/github-lists.ts), read every 10 minutes. */
  GITHUB_LISTS_ENABLED: boolDefaultTrue,
  /** Optional read-only token for public repositories; only raises the rate limit. */
  GITHUB_FEED_TOKEN: secret,

  /** TheirStack job search. No key = off. One credit per job returned, so the day and month are capped. Never log the key. */
  THEIRSTACK_API_KEY: secret,
  THEIRSTACK_MONTHLY_CAP: blankAsUnset(z.coerce.number().int().min(0).default(310)),
  THEIRSTACK_DAILY_CAP: blankAsUnset(z.coerce.number().int().min(0).default(10)),

  /** Startup discovery: public startup lists (the unofficial yc-oss list), resolved to job boards a batch at a time. Off by default. */
  STARTUP_DISCOVERY_ENABLED: bool,
  /** Most job-board requests one discovery run may make. */
  STARTUP_REQUEST_BUDGET: positive(800),

  /** AI step (server-only keys; never log them). No key and no OLLAMA_MODEL = the step is off. */
  GROQ_API_KEY: secret,
  GEMINI_API_KEY: secret,
  OPENROUTER_API_KEY: secret,
  OPENROUTER_MODEL: modelName("openai/gpt-oss-120b:free"),
  OLLAMA_MODEL: secret,
  OLLAMA_BASE_URL: blankAsUnset(z.string().url().default("http://host.docker.internal:11434/v1")),
  AI_FAST_MODEL: modelName("openai/gpt-oss-120b"),
  AI_WRITE_MODEL: modelName("gemini-3.8-flash"),
  GROQ_TPM: positive(6000),
  GROQ_RPM: positive(30),
  GEMINI_RPM: positive(10),
  AI_MAX_CALLS_PER_RUN: positive(25),
  AI_DAILY_CALL_CAP: positive(600),

  /** Resume tailoring by button, with no captured description: the job link is read through Jina Reader. */
  JINA_API_KEY: secret,
  JOB_POSTING_FETCH: boolDefaultTrue,
  /** "Tailor and use automatically": how long a run waits for the tailored resume before using the normal one. */
  TAILOR_INLINE_TIMEOUT_MS: positive(60_000),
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
