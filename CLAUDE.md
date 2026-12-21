# ApplyOS

Autonomous job application and recruiter outreach platform. A user queues job URLs; a worker drives a real browser (Playwright) inside a disposable Docker container to fill and submit applications. The user can watch the live browser in the React UI and take over mouse/keyboard for CAPTCHAs, logins, or final submission. Outreach messages to recruiters are generated as drafts and require explicit human approval before anything is sent.

This is a personal project (not affiliated with any employer). Next.js here is a recent major version with breaking changes: read the relevant guide in `node_modules/next/dist/docs/` before writing Next code (see `AGENTS.md`).

## Stack

- Next.js (App Router), TypeScript (strict), Tailwind CSS
- PostgreSQL 17 + Drizzle ORM (`postgres` driver), migrations via drizzle-kit
- Redis 7 + BullMQ for job queues (Redis runs with `maxmemory-policy noeviction`)
- Browser runner: Docker image with Xvfb + Chromium + x11vnc + websockify (noVNC in the UI), supervised by a fail-fast `entrypoint.sh` (no supervisord)
- Better Auth (email + password, Drizzle adapter, uuid ids) for authentication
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
- **Runner container**: one per application, ephemeral, no published host ports, named `applyos-run-<applicationId>` on the `applyos_runners` network. That network is Docker-`internal: true`: it has no route to the internet, and Postgres and Redis are not attached. The only way out is the **egress proxy** (`docker/egress-proxy`, squid), which is attached to both the runner network and an `applyos_egress` network and refuses anything but public websites on ports 80/443 (loopback, private ranges, link-local/cloud metadata, CGNAT and reserved space are denied; squid resolves hostnames itself, so the check is on the address it connects to). Chromium is started with `--proxy-server` (and `--proxy-bypass-list=<-loopback>`) from `RUNNER_EGRESS_PROXY`; `RUNNER_PROXY_BYPASS` (dev only: the fixture site) is refused in production.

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
    job-url.ts              normalizeJobUrl: validation (public hosts only) + dedupe key; one test file per ATS
  lib/                      env.ts (zod-validated env), redis.ts, small shared utils
  queue/                    queue names + typed job payloads shared by app and worker
  worker/                   BullMQ worker entrypoint and processors
  gateway/                  live-view WebSocket proxy: server.ts, rfb-filter.ts (input filtering), session-auth.ts, env.ts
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
pnpm dev:outreach-seed <email>  # two sample outreach drafts for an existing user (mail goes to Mailpit, http://localhost:8025)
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

Env: copy `.env.example` to `.env` (set `RUNNER_SECRET_KEY`, at least 32 chars: `openssl rand -hex 32`) (gitignored). `.env` is used rather than `.env.local` so drizzle-kit and tsx can read it. Auth also needs `BETTER_AUTH_SECRET` (at least 32 chars; `openssl rand -hex 32`) and `BETTER_AUTH_URL`; uploads go to `STORAGE_DIR` (default `.data/uploads`, gitignored).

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
- The viewer page never puts a token in a URL: a session-checked Server Action issues it (owner-scoped in the same UPDATE) and the client passes it in the WebSocket subprotocol. `viewOnly` in noVNC is cosmetic; the gateway filter is the enforcement.
- Runner containers run on an internal Docker network and publish NO host ports. x11vnc listens on localhost inside the container; websockify fronts it.
- Browsers never connect to a container directly. They go through the gateway with a short-lived (5 min), single-use token. `issueLiveViewToken()` stores only the sha256 (`vnc_token_hash`) plus a scope (`VIEW` or `CONTROL`) and expiry; `redeemLiveViewToken()` consumes it atomically. One token slot per application: issuing replaces any unredeemed token. `CONTROL` tokens can only be issued while AWAITING_HUMAN.
- The token travels in the WebSocket subprotocol (`Sec-WebSocket-Protocol: binary, applyos.token.<token>`), never in the URL or query string. Dev viewer URLs carry it in the `#fragment`.
- Every port a runner exposes needs the per-runner secret: `deriveRunnerSecret(RUNNER_SECRET_KEY, applicationId, attempt)` (HMAC, never stored). Websockify only accepts it as its token; the CDP guard only accepts it as a bearer token. Without it, hostile page JavaScript in one runner could reach another runner's VNC or CDP.
- The gateway computes the runner address from the application id and only uses DB fields (`runner_host`, `vnc_ws_port`) as a consistency check, so a tampered row cannot steer it elsewhere (SSRF).
- Chromium's CDP port is unauthenticated, so it is never exposed directly: `docker/browser-runner/cdp-guard.mjs` checks the bearer token, rewrites `Host`, strips `Origin`, and proxies to loopback.
- Sessions are view-only by default. Mouse/keyboard takeover needs a `CONTROL` token and is enforced by the gateway's `RfbClientFilter`, which drops input messages (key, pointer, clipboard, desktop-size, QEMU key) unless the session is CONTROL **and** the application is currently AWAITING_HUMAN. A CONTROL session's input is only forwarded while the application is AWAITING_HUMAN, so it is view-only while the run is RUNNING (the human and the bot never drive together) and regains control if the same attempt pauses for the human again. Only the demotion of a CONTROL session after 5 idle minutes is permanent. The noVNC `viewOnly` flag is UI only, not security. Unknown RFB messages close the connection (fail closed).
- Never store a raw VNC token. Never log tokens.

**Containers**
- One ephemeral container per application with CPU/memory/PID limits, non-root user, read-only root FS except `/tmp`, hard timeout.
- Only the worker may talk to the Docker API, and in the compose runtime it does so through `docker-proxy` (tecnativa/docker-socket-proxy: `CONTAINERS=1`, `POST=1`; images, volumes, networks, swarm are refused; creating an exec instance is allowed but starting one is refused with 403, so exec is unusable) over the internal `applyos_dockerapi` network via `DOCKER_HOST=tcp://docker-proxy:2375`. Only `docker-proxy` mounts the socket. Never mount the Docker socket into the Next app, gateway or worker. In production the worker refuses to start without a `tcp://` `DOCKER_HOST`, `RUNNER_EGRESS_PROXY`, and with a bypass list. `src/worker/docker/docker-api.test.ts` pins the exact Docker API calls the client makes; if it changes, review the proxy settings. Limits: the proxy cannot inspect a create request, so a compromised worker could still ask for a privileged container; the real fix is rootless Docker or a runtime such as gVisor/Sysbox. Verify the network boundaries with `pnpm ops:verify-egress`.
- Container shape is built by the pure `buildRunnerContainerSpec()` (snapshot-tested): no ports, read-only rootfs, `CapDrop ALL`, no host mounts, limits. Chromium uses `docker/browser-runner/seccomp-chromium.json` (Docker's default profile plus clone/unshare/setns for its sandbox). `--no-sandbox` is dev-only and refused in production.
- Runner start failures (`CONTAINER_START_FAILED`) include the container state (status, exit code, OOM) and a redacted log tail, read via `inspectRunner` before the container is removed; the health wait is `RUNNER_HEALTH_TIMEOUT_MS` (default 60s) and fails fast if the container has exited. The worker reaches runners by container IP (`runnerAddress`, from inspect) because Docker's embedded DNS is intermittently unreliable from Node; the `applyos-run-<id>` hostname is only a fallback.
- A reaper (`src/worker/processors/reconcile.ts`, runs every 60s) reconciles containers against DB status: kills orphans and stale attempts, fails runs whose worker died (`WORKER_LOST`, no heartbeat) or whose container vanished (`RUNNER_LOST`), times out stuck human waits, and re-enqueues QUEUED applications that lost their job. Scope is one Docker host.

**Authentication and authorization**
- Sessions are Better Auth cookies (`sessions` table). The Next `proxy.ts` is only an optimistic redirect for signed-out users; it is NOT a security boundary.
- Every page, route handler and Server Action that touches user data calls `verifySession()` (`src/lib/session.ts`) itself and scopes queries by the returned `userId`. Layouts do not re-render on navigation, so never rely on them for checks. Server Actions are public endpoints.
- Post-login `next` redirects go through `safeNextPath()` (relative paths only).
- Auth error messages are generic (no account enumeration) and credentials are never logged.
- The gateway (`GATEWAY_REQUIRE_SESSION`, default true) validates the session cookie on every live-view upgrade, before redeeming the token, and requires the session's user to equal the token's `user_id`. `false` exists only for cookie-less `wscat` smoke tests and is refused in production.

**Personal data**
- Never log `resume_data`, `eeo_defaults`, `preferences`, or message bodies (use logger redaction).
- EEO answers: fill only when a form asks, and answer `DECLINE` whenever `eeoDefaults.consentedAt` is null. Do not select `eeo_defaults` unless needed; use explicit column lists.
- Files (resumes) live in private storage (`src/lib/storage.ts`); the DB stores only the opaque key (`resumes/<userId>/<uuid>.<ext>`). Keys are server-generated, upload type is decided by magic bytes (PDF/DOCX, 5 MB max), and downloads go through `/api/files/<token>`: a 5-minute HMAC-signed URL that additionally requires the caller to own the key.
- EEO choices are only stored when the user ticks the consent box; unticking resets every answer to `DECLINE` and clears `consentedAt`. The server (not the client) stamps the consent time (`resolveEeo`).
- EEO answers are encrypted at rest with AES-256-GCM (`src/lib/eeo-crypto.ts`, `src/db/eeo-storage.ts`) as soon as the user consents and gives a real answer; all-DECLINE with no consent stays plain because it holds nothing sensitive. The ciphertext is bound to the profile id (AAD), the key comes from `EEO_ENCRYPTION_KEY` (never the database), and writes refuse rather than fall back to plaintext without it. Read and write the column only through `readStoredEeo`/`prepareStoredEeo`. Rotate: move the old key to `EEO_ENCRYPTION_KEY_PREVIOUS`, set a new `EEO_ENCRYPTION_KEY`, run `pnpm db:encrypt-eeo`. A lost key means lost answers: back it up.

**Outreach**
- Nothing is sent without a recorded human approval (`approved_at`); the DB enforces it.
- LinkedIn is draft-only: the user sends manually. Respect CAN-SPAM for email.
- Default submission mode is human-in-the-loop (`FINAL_REVIEW`): the user clicks the final submit.

## BullMQ

- Use `jobId = applications.id` so a job cannot be enqueued twice. Enqueue with `attempts: 1` (never auto-retry a run: it could double-submit) and `removeOnComplete/removeOnFail: true` so a user retry (FAILED -> QUEUED) can re-enqueue under the same id.
- Redis connections for the worker need `maxRetriesPerRequest: null`.
- Worker concurrency must not exceed container capacity (`MAX_RUNNERS`). `maxStalledCount: 0`: a crashed worker's job fails instead of re-running.
- Outreach emails use their own queue (`outreach-send`): the Next app enqueues on approval with `jobId = <draftId>-v<contentVersion>`, a delay (`OUTREACH_SEND_DELAY_MS`, the undo window), `attempts: 1`. The worker claims APPROVED -> SENDING for that exact version BEFORE it contacts the mail server, so an edit, reject or manual send in the meantime makes the job a no-op. A send is never retried automatically; a crash mid-send leaves SENDING and the reaper fails it as delivery unknown. Mail goes From our domain with the user's name, Reply-To the user, Bcc the user (`OUTREACH_BCC_SELF`), and a deterministic Message-ID per (draft, version). Never log addresses or bodies; failure reasons use SMTP codes only.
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
- **M2** (done): runner image, worker, container lifecycle, live-view gateway, stub filler. Still open from M2: a dev-only noVNC viewer page and an end-to-end script (both need a Docker daemon to verify).
- **M3** (done, PR #2): Better Auth (migration 0002), login/signup/dashboard, profile editor (basics, work, education, skills, preferences, EEO consent), resume upload with private storage, gateway session check.
- **M4** (done, PRs #5-#7): noVNC live viewer + takeover (`/applications/<id>/live`), application queue UI (`/applications`), outreach drafts (written by the model, or by hand), review/approval bound to a content version, and an email send worker with an undo window.
- **M4.5** (done): job discovery. `/jobs` reads public company job lists (Greenhouse, Lever, Ashby, Workday) on a worker schedule, matches them to the user's saved search with free rules, and the user ticks roles to queue. LinkedIn and Indeed are never fetched.
- **M5** (next): the real form filler (deterministic field mapping first, the model only for leftovers, unknown fields hand off to the human), plus the pre-launch safety items below.

## Open items

- Playwright connects to Chromium in the runner over CDP from the worker; pin the Playwright version to the image's browser.
- Email verification and password reset need an email sender (drafts only, never auto-send); `requireEmailVerification` is off until then.
- Production cookies: the gateway must be reachable on a host that receives the session cookie (same site, or set Better Auth cross-subdomain cookies) and its origin must be in `GATEWAY_ALLOWED_ORIGINS`.
- Job URLs are validated for public hosts only at input time (no localhost, private IPs, bare IPs, non-http(s)). Redirects and DNS tricks after that are handled by the egress proxy at connect time (small DNS-rebinding window remains; IPv6 deny rules are in `squid.conf` but untested where IPv6 is off, which is Docker's default).
- The live viewer has been typechecked and its token/signal logic tested, but not driven in a real browser against a running runner (needs a Docker daemon).
- Replace `LocalDiskStorage` with S3/GCS (same `ObjectStorage` interface) before real users; serve downloads from a separate origin or keep `Content-Disposition: attachment` + `nosniff`.
- Add malware scanning for uploads and a per-user upload quota before real users.
- On a cloud host, also block the metadata address (169.254.169.254) at the host firewall and run Docker rootless or under gVisor/Sysbox; the socket proxy narrows the Docker API but does not make it safe. Pin `tecnativa/docker-socket-proxy` by digest.
- Draft generation (`generateOutreachDraft`, `/outreach` form): runs in the Next Server Action (one short model call, 30s timeout), not the queue. `ANTHROPIC_API_KEY` is server-only. Sent to Anthropic: name, summary, last three roles with up to three highlights, skills, education, company, role, recruiter NAME and the user's optional note. Never sent: email, phone, links, location, preferences, EEO answers, the recruiter's email or LinkedIn URL. Output is forced through a `write_outreach` tool call and validated like untrusted input (no placeholders, no control characters, length caps, LinkedIn <= 300 chars); the result is always a DRAFT. Per-user cap `OUTREACH_GEN_PER_HOUR`, failing closed if Redis is down. Bump `PROMPT_VERSION` when the prompt or rules change.
- Job postings for drafts come from pasted text or from Jina Reader (`r.jina.ai`, a third party), never from our server fetching the job site. The server only calls the fixed reader host (redirects refused, 20s timeout, 300 KB read cap, token budget header), sends only the cleaned job link (no tracking parameters, no fragment, public hosts only, never LinkedIn/Indeed), and caps the text at 20k characters. Posting text is untrusted: escaped inside `<job_posting>`, the prompt says to ignore instructions in it, and output validation still applies. `JOB_POSTING_FETCH=false` switches fetching off; `JINA_API_KEY` is optional and only raises the rate limit.
- Outreach send: no per-user daily send cap or rate limit yet (add before real users); attachments (resume) are not sent; configure SPF/DKIM/DMARC for `MAIL_FROM_ADDRESS` before sending real mail; draft generation (LLM) is not built.
- Runs do not survive a worker restart (they fail as `WORKER_SHUTDOWN` and the user retries).

## Form filling

- `src/worker/automation/greenhouse-filler.ts` fills Greenhouse hosted boards only (`job-boards.greenhouse.io`, `boards.greenhouse.io` and the `.eu` variants, https). Embedded forms on a company domain (`gh_jid`, iframes) are NOT supported: `matches()` is false and the stub filler (fallback, via `createSelectFiller`) fails them.
- Flow: open the job URL, hand off on a visible CAPTCHA or login wall, find the form (clicking the page's own exact-text "Apply" / "Apply for this job" control only if the form is not there yet), read every field with ONE in-page `evaluate` (`greenhouse/enumerate.ts`, Zod-validated in the worker), map each field with the pure `src/domain/form-field-mapping.ts` from `CandidateAnswers` (`src/domain/candidate-answers.ts`: resume + non-EEO preferences), fill, upload the stored resume as an in-memory payload, then stop.
- Hard rules: the agent NEVER submits. `GuardedActor` (`greenhouse/actions.ts`) is the only code touching the page and offers only fill, selectOption, check, setInputFiles, clicking a `role=option` of a react-select, and the Apply control; no generic click, no key presses, selectors containing "submit" are refused. The run always ends in a `FINAL_REVIEW` handoff whose `isResolved` is read-only (URL contains `/confirmation`, or the page says "Thank you for applying" / "application has been submitted"). CAPTCHAs and logins are handed off, never solved.
- Unknown or unfillable REQUIRED fields (essays, consents, anything the mapper cannot answer, a fill that did not stick, a field that times out) are collected into ONE `UNKNOWN_FIELD` handoff; optional unknowns stay blank. Each field action has its own timeout and degrades to a human handoff instead of failing the run. Select/radio answers must be an option the form offers; salary, relocation, start date and work authorization are answered only when the matching preference is set.
- EEO/demographic fields are not touched (`eeoDefaults` is not read by the filler); required EEO questions go to the human.
- No model is used yet: everything is deterministic rules. Never log field labels, values, resume content or profile data (`FillerContext.log` takes codes and counts only).
- Known gaps: comboboxes whose options are only known after opening (e.g. "how did you hear" as react-select) go to the human; the in-page enumeration is tested only against a fake DOM and has not been run on real Greenhouse pages.

## Job discovery

- Tables: `job_sources` (shared company lists), `job_postings` (open roles, no description text stored), `job_searches` (one saved search per user, zod-validated jsonb), `job_matches` (user, posting, score, NEW/SAVED/DISMISSED/QUEUED). Migration 0004.
- The worker queue `job-sync` runs `runJobSync` every `JOB_SYNC_INTERVAL_MINUTES` (default 360) and on "Refresh now" (`jobId=job-sync-now`). It reads each due source sequentially with `JOB_SYNC_REQUEST_GAP_MS` between requests, upserts postings, closes postings missing from a COMPLETE list (Workday searches are not complete lists, so they never close there), runs a staleness sweep, then re-matches every user with a saved search. One bad source never stops the run; its short error code is stored, and after 5 failures in a row it is switched off (re-adding it switches it back on).
- Staleness sweep: once per run, after the source loop, `closeStalePostings` closes every open posting not seen for `JOB_POSTING_STALE_DAYS` (default 21). This is what ends filled Workday jobs and the postings of a source that was switched off or stopped syncing, neither of which ever reports a posting gone; the count is logged as `staleClosed`. Keep the window well above the sync interval, or a source that is merely slow would lose its postings.
- A forced run is not "ignore the age": `listDueSources` takes one effective minimum age, and forced runs use `FORCED_SYNC_MIN_AGE_MS` (10 minutes) instead of the scheduled ~90% of the interval. A newly added or never-synced source is still read immediately (re-adding clears `lastSyncedAt`), but pressing "Refresh now" repeatedly does almost nothing instead of re-reading every company list each time.
- `ensureStarterSources` is a one-time seed: it only inserts when `job_sources` is empty, so a sync does not redo ~60 upserts and a starter source someone removed does not come back. Consequence: if a company is added before the first sync ever runs, the starter list is never seeded.
- Fetchers (`src/lib/ats-fetchers.ts`) call fixed hosts only (`boards-api.greenhouse.io`, `api.lever.co` with an EU fallback, `api.ashbyhq.com`, `<tenant>.wd<N>.myworkdayjobs.com`). The only variable is a slug that `src/domain/job-sources.ts` validates first (Workday slug is `tenant/wdN/site`). Redirects are refused, responses are capped (25 MB) and time limited (30 s), every item is validated on its own, and posting links must pass `normalizeJobUrl` (public hosts only). Nothing logs response bodies.
- Matching is rules, no model: title keywords AND a required engineering word, excluded words (senior, levels II/III...), a years-of-experience limit read from the posting text (`extractMinYears`: largest minimum wins, "preferred" mentions ignored; Workday lists have no text so years stay unknown and the UI says so), location tiers (preferred city > preferred state > remote US > other US; non-US dropped when `usOnly`). `PostingForMatch` is pure and unit-tested.
- LinkedIn and Indeed are not fetched: they ban automated access. `/jobs` shows search links built from the saved search; the user pastes a job link under Applications.
- Queueing a match goes through `createApplication` and the normal run queue. Nothing is applied to automatically: the form filler still stops at the final review.
- `STARTER_SOURCES` was written from memory and is NOT verified against the live boards; dead slugs show up as failing sources and switch themselves off. The source list is shared by all users (capped at 400); before real users, add per-user source ownership or an admin review of added companies.
- Not built: description-based scoring for Workday (needs a detail request per job), per-user daily limits on adding companies, email alerts for new matches.
