# ApplyOS

Autonomous job application and recruiter outreach platform. A user queues job URLs; a worker drives a real browser (Playwright) inside a disposable Docker container to fill and submit applications. The user can watch the live browser in the React UI and take over mouse/keyboard for CAPTCHAs, logins, or final submission. Outreach messages to recruiters are generated as drafts and require explicit human approval before anything is sent.

This is a personal project (not affiliated with any employer). Next.js here is a recent major version with breaking changes: read the relevant guide in `node_modules/next/dist/docs/` before writing Next code (see `AGENTS.md`).

## Stack

- Next.js (App Router), TypeScript (strict), Tailwind CSS
- PostgreSQL 17 + Drizzle ORM (`postgres` driver), migrations via drizzle-kit
- Redis 7 + BullMQ for job queues (Redis runs with `maxmemory-policy noeviction`)
- Browser runner: Docker image with Xvfb + Chromium + x11vnc + websockify (noVNC in the UI), supervised by a fail-fast `entrypoint.sh` (no supervisord)
- zod for every validation boundary; pnpm as package manager

## Architecture

```
 Browser (React UI, noVNC) ──HTTPS──► Next.js app (src/app) ──► Postgres
          │                                  │
          │ WSS (short-lived token)          └─► BullMQ queue (Redis)
          ▼                                            │
   Live-view gateway (src/gateway)                     ▼
          │ internal Docker network          Worker process (src/worker)
          ▼                                            │ Docker API + CDP/Playwright
   Runner container (Xvfb, Chromium, x11vnc, websockify) ◄──┘
```

- **Next app** serves UI and route handlers: auth, CRUD, enqueueing jobs. It never runs browsers and never touches the Docker socket.
- **Worker** is a separate Node process (`pnpm worker:dev` on the host, or the `worker` compose service; the compose service is the one that can reach runner containers on macOS). It consumes BullMQ queues, starts/stops runner containers, drives Playwright, and is the only component that moves an application through its state machine while a run is live.
- **Gateway** (`src/gateway`, `pnpm gateway:dev` / `gateway` compose service) is a separate process that authenticates and proxies live-view WebSockets, because Next route handlers cannot upgrade WebSockets.
- **Runner container**: one per application, ephemeral, no published host ports, named `applyos-run-<applicationId>` on the `applyos_runners` bridge network (outbound internet allowed so Chromium can load job pages; Postgres and Redis are not attached). "Internal" in this doc means *no published ports*, not Docker's `internal: true`, which would block internet access.

## Folder structure

```
CLAUDE.md  AGENTS.md  docker-compose.yml  drizzle.config.ts
drizzle/                    generated SQL migrations (committed; never hand-edit after applying)
docker/browser-runner/      runner image: Dockerfile, entrypoint, supervisord config
src/
  app/                      Next App Router (UI + route handlers)
  components/               React components (UI milestone)
  db/
    schema.ts               ALL tables, enums, relations, inferred types (single file)
    types.ts                zod schemas + types for jsonb columns
    index.ts                drizzle client singleton
  domain/
    application-status.ts   status state machine (only place transitions are defined)
  lib/                      env.ts (zod-validated env), redis.ts, small shared utils
  queue/                    queue names + typed job payloads shared by app and worker
  worker/                   BullMQ worker entrypoint and processors
  gateway/                  live-view WebSocket proxy: server.ts, rfb-filter.ts (input filtering), env.ts
  test/                     shared test helpers (in-memory Postgres via PGlite)
scripts/dev/                dev harness: seed, enqueue, token, signal
docker/fixtures/            static fixture job site (form -> CAPTCHA-style page -> review -> submitted)
```

Import rules:
- `src/app` and `src/components` must never import `src/worker` or `src/gateway`.
- `src/worker` and `src/gateway` may import `db`, `domain`, `queue`, `lib`.
- `src/db` must never be imported from client components. Do not import `server-only` modules from worker code.

## Commands

```bash
pnpm services:up      # start Postgres + Redis (docker compose)
pnpm services:down
pnpm dev              # Next dev server
pnpm worker:dev       # worker with watch (host; cannot reach runners on macOS, use the compose service)
pnpm gateway:dev      # gateway with watch
pnpm test             # Vitest (unit, PGlite DB tests, real-Redis processor tests, gateway tests)
pnpm runner:build     # build the runner image (applyos-runner:dev)
pnpm runtime:up       # compose profile 'runtime': worker + gateway + fixtures
pnpm dev:seed         # create a test application against the fixture site, prints its id
pnpm dev:enqueue <id> # enqueue it
pnpm dev:token <id> [--control]   # issue a live-view token (VIEW by default)
pnpm dev:signal <id> resume|cancel
pnpm typecheck        # tsc --noEmit
pnpm lint
pnpm db:generate      # create a migration from schema.ts changes
pnpm db:migrate       # apply migrations
pnpm db:check         # verify migration consistency
pnpm db:studio
pnpm db:smoke         # constraint smoke test against the local DB
```

Env: copy `.env.example` to `.env` (set `RUNNER_SECRET_KEY`, at least 32 chars: `openssl rand -hex 32`) (gitignored). `.env` is used rather than `.env.local` so drizzle-kit and tsx can read it.

## Data model (summary)

- `users` 1—N `candidate_profiles` (one default per user; `resume_data`, `eeo_defaults`, `preferences` are jsonb typed from `src/db/types.ts`).
- `candidate_profiles` 1—N `applications`; `applications` 1—N `application_events` (audit log) and 1—N `outreach_drafts`.
- `applications` is unique on `(user_id, job_url_normalized)`. A retry reuses the row (FAILED → QUEUED, `attempt_count++`).
- Several invariants are enforced by Postgres CHECK constraints and partial unique indexes (status vs timestamps, VNC fields only while live, one live session per host+port, outreach APPROVED/SENT requires `approved_at`). Do not work around them; fix the code.

### Application status state machine

| From | Allowed next |
|---|---|
| QUEUED | RUNNING, FAILED (cancel) |
| RUNNING | AWAITING_HUMAN, SUBMITTED, FAILED |
| AWAITING_HUMAN | RUNNING, SUBMITTED, FAILED (timeout/abandon) |
| FAILED | QUEUED (retry) |
| SUBMITTED | none |

Rules:
- Define and check transitions only in `src/domain/application-status.ts`.
- Persist with compare-and-swap: `UPDATE ... SET status = $to WHERE id = $id AND status = $from RETURNING *`. Zero rows means illegal or lost a race: throw.
- In the same transaction insert an `application_events` row.
- Leaving RUNNING/AWAITING_HUMAN for a non-live status clears `container_id`, `runner_host`, `vnc_ws_port` and all `vnc_token_*` columns and triggers container teardown.
- Use `transitionApplication()` (`src/db/application-transitions.ts`); it does the CAS, the event row, and an optional `expectedAttempt` fence against stale jobs. `buildTransitionPatch()` in `src/domain/application-transition.ts` is the pure part.
- There is no CANCELLED status; cancel is FAILED with `failure_code = 'CANCELLED'`.

## Security rules (non-negotiable)

**Live view / takeover**
- Runner containers run on an internal Docker network and publish NO host ports. x11vnc listens on localhost inside the container; websockify fronts it.
- Browsers never connect to a container directly. They go through the gateway with a short-lived (5 min), single-use token. `issueLiveViewToken()` stores only the sha256 (`vnc_token_hash`) plus a scope (`VIEW` or `CONTROL`) and expiry; `redeemLiveViewToken()` consumes it atomically. One token slot per application: issuing replaces any unredeemed token. `CONTROL` tokens can only be issued while AWAITING_HUMAN.
- The token travels in the WebSocket subprotocol (`Sec-WebSocket-Protocol: binary, applyos.token.<token>`), never in the URL or query string. Dev viewer URLs carry it in the `#fragment`.
- Every port a runner exposes needs the per-runner secret: `deriveRunnerSecret(RUNNER_SECRET_KEY, applicationId, attempt)` (HMAC, never stored). Websockify only accepts it as its token; the CDP guard only accepts it as a bearer token. Without it, hostile page JavaScript in one runner could reach another runner's VNC or CDP.
- The gateway computes the runner address from the application id and only uses DB fields (`runner_host`, `vnc_ws_port`) as a consistency check, so a tampered row cannot steer it elsewhere (SSRF).
- Chromium's CDP port is unauthenticated, so it is never exposed directly: `docker/browser-runner/cdp-guard.mjs` checks the bearer token, rewrites `Host`, strips `Origin`, and proxies to loopback.
- Sessions are view-only by default. Mouse/keyboard takeover needs a `CONTROL` token and is enforced by the gateway's `RfbClientFilter`, which drops input messages (key, pointer, clipboard, desktop-size, QEMU key) unless the session is CONTROL **and** the application is currently AWAITING_HUMAN. When the run resumes, CONTROL sessions drop to view-only, so the human and the bot never drive together. Idle CONTROL sessions demote after 5 minutes. The noVNC `viewOnly` flag is UI only, not security. Unknown RFB messages close the connection (fail closed).
- Never store a raw VNC token. Never log tokens.

**Containers**
- One ephemeral container per application with CPU/memory/PID limits, non-root user, read-only root FS except `/tmp`, hard timeout.
- Only the worker may talk to the Docker API. Never mount the Docker socket into the Next app or gateway. (In dev the worker holds the socket, which is root-equivalent on the host; put a socket proxy in front before anything real.)
- Container shape is built by the pure `buildRunnerContainerSpec()` (snapshot-tested): no ports, read-only rootfs, `CapDrop ALL`, no host mounts, limits. Chromium uses `docker/browser-runner/seccomp-chromium.json` (Docker's default profile plus clone/unshare/setns for its sandbox). `--no-sandbox` is dev-only and refused in production.
- A reaper (`src/worker/processors/reconcile.ts`, runs every 60s) reconciles containers against DB status: kills orphans and stale attempts, fails runs whose worker died (`WORKER_LOST`, no heartbeat) or whose container vanished (`RUNNER_LOST`), times out stuck human waits, and re-enqueues QUEUED applications that lost their job. Scope is one Docker host.

**Personal data**
- Never log `resume_data`, `eeo_defaults`, `preferences`, or message bodies (use logger redaction).
- EEO answers: fill only when a form asks, and answer `DECLINE` whenever `eeoDefaults.consentedAt` is null. Do not select `eeo_defaults` unless needed; use explicit column lists.
- Files (resumes) live in private storage; store keys, hand out signed URLs.
- EEO fields must be encrypted at the application level before any real users (tracked follow-up).

**Outreach**
- Nothing is sent without a recorded human approval (`approved_at`); the DB enforces it.
- LinkedIn is draft-only: the user sends manually. Respect CAN-SPAM for email.
- Default submission mode is human-in-the-loop (`FINAL_REVIEW`): the user clicks the final submit.

## BullMQ

- Use `jobId = applications.id` so a job cannot be enqueued twice. Enqueue with `attempts: 1` (never auto-retry a run: it could double-submit) and `removeOnComplete/removeOnFail: true` so a user retry (FAILED -> QUEUED) can re-enqueue under the same id.
- Redis connections for the worker need `maxRetriesPerRequest: null`.
- Worker concurrency must not exceed container capacity (`MAX_RUNNERS`). `maxStalledCount: 0`: a crashed worker's job fails instead of re-running.
- Human -> worker signals (RESUME, CANCEL) travel on a per-run Redis Stream (`applyos:run:<id>:signals`), not pub/sub, so none are lost. Status changes are also published on `applyos:app-status` for the gateway.
- While a human acts (AWAITING_HUMAN) automation is read-only: it only polls the page and listens for signals. CAPTCHAs are never solved or bypassed by automation.
- Job payloads are zod-validated types in `src/queue`.

## Coding conventions

- TypeScript strict; no `any`; prefer `unknown` + zod parse at boundaries (env, request bodies, job payloads, jsonb writes).
- jsonb columns: `$type<>()` is compile-time only. Always `Schema.parse()` from `src/db/types.ts` before writing.
- Named exports only (except Next files that require default exports).
- Schema changes go through `pnpm db:generate` and a committed migration. Never `drizzle-kit push` against a shared database.
- Table and column names are snake_case in SQL, camelCase in TS. Primary keys are uuid. Timestamps are `timestamptz`.
- Route handlers and server actions validate input with zod and check ownership (`user_id`) on every query.
- Keep modules small; domain rules live in `src/domain`, not in route handlers.
- Tests: Vitest for domain logic (state machine, URL normalization); one test file per ATS for `normalizeJobUrl` (some ATS job IDs live in query strings and must be preserved).
- Commits: small, imperative subject lines; migrations committed with the schema change that produced them.

## Roadmap

- **M1** (done): repo init, `CLAUDE.md`, Drizzle schema, local Postgres/Redis, migrations.
- **M2** (this milestone): runner image, worker, container lifecycle, live-view gateway, stub filler. Still to do from M2: a dev-only noVNC viewer page and an end-to-end script (both need a Docker daemon to verify).
- **M3**: auth (Better Auth; adds its own tables in a follow-up migration), profile and resume UI.
- **M4**: application queue UI, takeover UI, outreach draft review/approval.

## Open items

- Encrypt `eeo_defaults` at rest (application-level AES-GCM) before real users.
- Playwright connects to Chromium in the runner over CDP from the worker; pin the Playwright version to the image's browser.
- Gateway is a standalone Node process; in M3 also require the session cookie's user to equal the redeemed `user_id`.
- Before real users: route runner Chromium through an egress proxy that blocks private IP ranges (SSRF), and put a Docker socket proxy in front of the worker.
- Runs do not survive a worker restart (they fail as `WORKER_SHUTDOWN` and the user retries).
