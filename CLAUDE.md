# ApplyOS

Autonomous job application and recruiter outreach platform. A user queues job URLs; a worker drives a real browser (Playwright) inside a disposable Docker container to fill and submit applications. The user can watch the live browser in the React UI and take over mouse/keyboard for CAPTCHAs, logins, or final submission. Outreach messages to recruiters are generated as drafts and require explicit human approval before anything is sent.

This is a personal project (not affiliated with any employer). Next.js here is a recent major version with breaking changes: read the relevant guide in `node_modules/next/dist/docs/` before writing Next code (see `AGENTS.md`).

## Stack

- Next.js (App Router), TypeScript (strict), Tailwind CSS
- PostgreSQL 17 + Drizzle ORM (`postgres` driver), migrations via drizzle-kit
- Redis 7 + BullMQ for job queues (Redis runs with `maxmemory-policy noeviction`)
- Browser runner: Docker image with Xvfb + Chromium + x11vnc + websockify (noVNC in the UI)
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
- **Worker** is a separate Node process (`pnpm worker:dev`). It consumes BullMQ queues, starts/stops runner containers, drives Playwright, and is the only component that moves an application through its state machine while a run is live.
- **Gateway** (M2+) is a separate process that authenticates and proxies live-view WebSockets, because Next route handlers cannot upgrade WebSockets.
- **Runner container**: one per application, ephemeral, no published host ports.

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
  gateway/                  live-view WebSocket proxy (M2+)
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
pnpm worker:dev       # worker with watch
pnpm typecheck        # tsc --noEmit
pnpm lint
pnpm db:generate      # create a migration from schema.ts changes
pnpm db:migrate       # apply migrations
pnpm db:check         # verify migration consistency
pnpm db:studio
pnpm db:smoke         # constraint smoke test against the local DB
```

Env: copy `.env.example` to `.env` (gitignored). `.env` is used rather than `.env.local` so drizzle-kit and tsx can read it.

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
- Leaving RUNNING/AWAITING_HUMAN clears `container_id`, `vnc_ws_port`, `vnc_token_hash` and triggers container teardown.
- There is no CANCELLED status; cancel is FAILED with `failure_code = 'CANCELLED'`.

## Security rules (non-negotiable)

**Live view / takeover**
- Runner containers run on an internal Docker network and publish NO host ports. x11vnc listens on localhost inside the container; websockify fronts it.
- Browsers never connect to a container directly. They go through the gateway with a short-lived (~5 min), single-use token. The gateway compares its sha256 against `vnc_token_hash` and checks expiry, ownership, and that status is RUNNING or AWAITING_HUMAN.
- Sessions are view-only by default. Mouse/keyboard takeover needs a separate server-enforced token (gateway input filtering or x11vnc without `-viewonly`). The noVNC `viewOnly` flag is UI only, not security.
- Never store a raw VNC token. Never log tokens.

**Containers**
- One ephemeral container per application with CPU/memory/PID limits, non-root user, read-only root FS except `/tmp`, hard timeout.
- Only the worker may talk to the Docker API. Never mount the Docker socket into the Next app or gateway.
- A reaper job reconciles running containers against DB status and kills orphans.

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

- Use `jobId = applications.id` so a job cannot be enqueued twice.
- Redis connections for the worker need `maxRetriesPerRequest: null`.
- Worker concurrency must not exceed container capacity.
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

- **M1** (this milestone): repo init, `CLAUDE.md`, Drizzle schema, local Postgres/Redis, migrations.
- **M2**: runner image, worker, container lifecycle, live-view gateway.
- **M3**: auth (Better Auth; adds its own tables in a follow-up migration), profile and resume UI.
- **M4**: application queue UI, takeover UI, outreach draft review/approval.

## Open items

- Encrypt `eeo_defaults` at rest (application-level AES-GCM) before real users.
- Playwright connects to Chromium in the runner over CDP from the worker; pin the Playwright version to the image's browser.
- Decide gateway deployment (standalone Node process vs reverse proxy with `auth_request`).
