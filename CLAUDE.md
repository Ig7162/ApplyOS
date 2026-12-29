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
pnpm doctor           # check the stack from the host: services, runner image, worker, DNS/internet vs egress proxy; prints the fix command per failure
pnpm runtime:up       # compose profile 'runtime': worker + gateway + fixtures + ops (self-healing)
pnpm dev:seed         # create a test application against the fixture site, prints its id
pnpm dev:enqueue <id> # enqueue it
pnpm dev:outreach-seed <email>  # two sample outreach drafts for an existing user (mail goes to Mailpit, http://localhost:8025)
pnpm dev:token <id> [--control]   # issue a live-view token (VIEW by default)
pnpm dev:signal <id> resume|cancel
pnpm typecheck        # tsc --noEmit
pnpm lint
pnpm score:forms       # fill the practice forms and score each site (no browser, network or model; --all, --json)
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
| AWAITING_HUMAN | RUNNING, SUBMITTED, FAILED (parked as prepared, timeout, abandon) |
| FAILED | QUEUED (retry) |
| SUBMITTED | none |

Rules:
- Define and check transitions only in `src/domain/application-status.ts`.
- Persist with compare-and-swap: `UPDATE ... SET status = $to WHERE id = $id AND status = $from RETURNING *`. Zero rows means illegal or lost a race: throw.
- In the same transaction insert an `application_events` row.
- Leaving RUNNING/AWAITING_HUMAN for a non-live status clears `container_id`, `runner_host`, `vnc_ws_port` and all `vnc_token_*` columns and triggers container teardown.
- Use `transitionApplication()` (`src/db/application-transitions.ts`); it does the CAS, the event row, and an optional `expectedAttempt` fence against stale jobs. `buildTransitionPatch()` in `src/domain/application-transition.ts` is the pure part.
- There is no CANCELLED status; cancel is FAILED with `failure_code = 'CANCELLED'`. There is no PREPARED status either; a parked attempt is FAILED with `failure_code = 'PREPARED'` ("Prepared applications") and is never shown as a failure.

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
- `entrypoint.sh` starts Chromium with the password manager and autofill off (prefs written to `/tmp/profile/Default/Preferences` before launch): no save-password bubble over the page, nothing remembered. Image changes need `pnpm runner:build`.
- One ephemeral container per application with CPU/memory/PID limits, non-root user, read-only root FS except `/tmp`, hard timeout.
- Only the worker may talk to the Docker API, and in the compose runtime it does so through `docker-proxy` (tecnativa/docker-socket-proxy: `CONTAINERS=1`, `POST=1`; images, volumes, networks, swarm are refused; creating an exec instance is allowed but starting one is refused with 403, so exec is unusable) over the internal `applyos_dockerapi` network via `DOCKER_HOST=tcp://docker-proxy:2375`. Only `docker-proxy` mounts the socket. Never mount the Docker socket into the Next app, gateway or worker. In production the worker refuses to start without a `tcp://` `DOCKER_HOST`, `RUNNER_EGRESS_PROXY`, and with a bypass list. `src/worker/docker/docker-api.test.ts` pins the exact Docker API calls the client makes; if it changes, review the proxy settings. Limits: the proxy cannot inspect a create request, so a compromised worker could still ask for a privileged container; the real fix is rootless Docker or a runtime such as gVisor/Sysbox. Verify the network boundaries with `pnpm ops:verify-egress`.
- Container shape is built by the pure `buildRunnerContainerSpec()` (snapshot-tested): no ports, read-only rootfs, `CapDrop ALL`, no host mounts, limits. Chromium uses `docker/browser-runner/seccomp-chromium.json` (Docker's default profile plus clone/unshare/setns/chroot for its sandbox). `--no-sandbox` is dev-only and refused in production.
- Runner start failures (`CONTAINER_START_FAILED`) include the container state (status, exit code, OOM) and a redacted log tail, read via `inspectRunner` before the container is removed; the health wait is `RUNNER_HEALTH_TIMEOUT_MS` (default 60s) and fails fast if the container has exited. The worker reaches runners by container IP (`runnerAddress`, from inspect) because Docker's embedded DNS is intermittently unreliable from Node; the `applyos-run-<id>` hostname is only a fallback.
- A reaper (`src/worker/processors/reconcile.ts`, runs every 60s) reconciles containers against DB status: kills orphans and stale attempts, takes over runs whose worker died (`WORKER_LOST`, no heartbeat) or whose container vanished (`RUNNER_LOST`), times out stuck human waits, and re-enqueues QUEUED applications that lost their job. A lost run is restarted or kept as prepared ("Never lose"), never bare-failed unless Submit is on record. Scope is one Docker host.

**Authentication and authorization**
- Sessions are Better Auth cookies (`sessions` table). The Next `proxy.ts` is only an optimistic redirect for signed-out users; it is NOT a security boundary.
- Every page, route handler and Server Action that touches user data calls `verifySession()` (`src/lib/session.ts`) itself and scopes queries by the returned `userId`. Layouts do not re-render on navigation, so never rely on them for checks. Server Actions are public endpoints.
- Post-login `next` redirects go through `safeNextPath()` (relative paths only).
- Auth error messages are generic (no account enumeration) and credentials are never logged.
- The gateway (`GATEWAY_REQUIRE_SESSION`, default true) validates the session cookie on every live-view upgrade, before redeeming the token, and requires the session's user to equal the token's `user_id`. `false` exists only for cookie-less `wscat` smoke tests and is refused in production.

**Personal data**
- Submission screenshots are full pages of a filled form (personal data): never log them; 90-day retention.
- Never log `resume_data`, `eeo_defaults`, `preferences`, or message bodies (use logger redaction).
- EEO answers: fill only when a form asks, and answer `DECLINE` whenever `eeoDefaults.consentedAt` is null. Do not select `eeo_defaults` unless needed; use explicit column lists.
- Files (resumes) live in private storage (`src/lib/storage.ts`); the DB stores only the opaque key (`resumes/<userId>/<uuid>.<ext>`). Keys are server-generated, upload type is decided by magic bytes (PDF/DOCX, 5 MB max), and downloads go through `/api/files/<token>`: a 5-minute HMAC-signed URL that additionally requires the caller to own the key.
- EEO choices are only stored when the user ticks the consent box; unticking resets every answer to `DECLINE` and clears `consentedAt`. The server (not the client) stamps the consent time (`resolveEeo`).
- EEO answers are encrypted at rest with AES-256-GCM (`src/lib/eeo-crypto.ts`, `src/db/eeo-storage.ts`) as soon as the user consents and gives a real answer; all-DECLINE with no consent stays plain because it holds nothing sensitive. The ciphertext is bound to the profile id (AAD), the key comes from `EEO_ENCRYPTION_KEY` (never the database), and writes refuse rather than fall back to plaintext without it. Read and write the column only through `readStoredEeo`/`prepareStoredEeo`. Rotate: move the old key to `EEO_ENCRYPTION_KEY_PREVIOUS`, set a new `EEO_ENCRYPTION_KEY`, run `pnpm db:encrypt-eeo`. A lost key means lost answers: back it up.

**Outreach**
- Nothing is sent without a recorded human approval (`approved_at`); the DB enforces it.
- LinkedIn is draft-only: the user sends manually. Respect CAN-SPAM for email.
- Default submission mode is human-in-the-loop (`FINAL_REVIEW`): the user clicks the final submit. The one exception is opt-in automatic submission (off by default), see "Automatic submission".

## BullMQ

- Use `jobId = applications.id` so a job cannot be enqueued twice. Enqueue with `attempts: 5` + exponential backoff (15 s base) ONLY so the worker's pre-claim egress preflight can retry while the application stays QUEUED; after the claim the processor never throws (it records the outcome), so BullMQ never replays a started run. Transient failures after the claim (`classifyRunFailure`: network errors, `CONTAINER_START_FAILED`) are re-queued by the processor itself (FAILED -> QUEUED, `autoRetries` in the payload, max 4, never after a human was involved), final network failure is `NETWORK_ERROR` ("Couldn't reach the job site ... after N tries"). Original rule kept: never auto-retry anything that could double-submit and `removeOnComplete/removeOnFail: true` so a user retry (FAILED -> QUEUED) can re-enqueue under the same id.
- Redis connections for the worker need `maxRetriesPerRequest: null`.
- Two limits (`processors/run-capacity.ts`): `MAX_ACTIVE_RUNS` (default 2) caps RUNNING applications; `MAX_RUNNERS` (default 6) is the hard cap on live runners (RUNNING + AWAITING_HUMAN, plus any other running container). Run-queue concurrency is `MAX_RUNNERS`, since a waiting run keeps its job active. A job claims QUEUED -> RUNNING only when both limits allow (check and claim are serialized within one worker process, not across workers); otherwise the application stays QUEUED and the job is moved to delayed for 15 s (`DelayedError`, which uses up no attempt). Resuming from AWAITING_HUMAN is never gated, so RUNNING may briefly exceed `MAX_ACTIVE_RUNS`.
- `maxStalledCount: 0`: a crashed worker's job fails instead of re-running.
- Outreach emails use their own queue (`outreach-send`): the Next app enqueues on approval with `jobId = <draftId>-v<contentVersion>`, a delay (`OUTREACH_SEND_DELAY_MS`, the undo window), `attempts: 1`. The worker claims APPROVED -> SENDING for that exact version BEFORE it contacts the mail server, so an edit, reject or manual send in the meantime makes the job a no-op. A send is never retried automatically; a crash mid-send leaves SENDING and the reaper fails it as delivery unknown. Mail goes From our domain with the user's name, Reply-To the user, Bcc the user (`OUTREACH_BCC_SELF`), and a deterministic Message-ID per (draft, version). Never log addresses or bodies; failure reasons use SMTP codes only.
- A run holds its browser for the user only as long as "Never wait" allows (`domain/hold-policy.ts`), and at `HUMAN_WAIT_TIMEOUT_MS` (30 min) at the latest. It then parks ("Prepared applications"); `HUMAN_TIMEOUT` remains only when parking is impossible (nothing could be saved, or the reaper found a stuck wait). A return queued right after the user's answer has BullMQ priority 2 (`queuePriority`), just behind fast lane.
- Human -> worker signals (RESUME, CANCEL, CREATE_ACCOUNT, USE_SAVED_ACCOUNT) travel on a per-run Redis Stream (`applyos:run:<id>:signals`), not pub/sub, so none are lost. Status changes are also published on `applyos:app-status` for the gateway.
- While a human acts (AWAITING_HUMAN) automation is read-only: it only polls the page and listens for signals. CAPTCHAs are never solved or bypassed by automation.
- `SWAP_RESUME` (with `tailoredResumeId`) travels on the same stream. The human wait handles one at a time and keeps waiting; one that arrived between two waits is picked up at the next.
- `FILL_FIELD` (`label`, `fieldKind`, `values`; see "Inline fixes") travels there too and is the SECOND explicitly user-approved exception to "read-only while AWAITING_HUMAN": one field the user answered in the review panel, handled one at a time, written only through the adapter's guarded actor (fill / selectOption / check of that field; no click except that field's react-select input and option; never submit, never Enter/Tab, never another field). Never log the value.
- `SET_COVER_LETTER` (`coverLetterId`, `version`; see "Cover letters") is the THIRD explicitly user-approved exception, next to `SWAP_RESUME` and `FILL_FIELD`: the approved letter goes into this run's cover letter field only, by `setInputFiles` or fill through the adapter's guarded actor. No click, no key, no other field, never submit.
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
- A live browser does not survive a worker restart: a planned one drains first (parked or queued again; "Self-healing ops"), and `WORKER_SHUTDOWN` is left for what the drain cannot save. As a safety net, on startup `recoverLostRuns` (`processors/recover-startup.ts`) handles runs whose runner container is gone: RUNNING is queued again (at most twice per chain, spaced), else kept as prepared, as is AWAITING_HUMAN ("Never lose"); runs whose container still exists are left to the reaper (which never removes a container of a live, heartbeating AWAITING_HUMAN run).
- Self-healing network: compose services use `restart: unless-stopped`; squid resolves through public resolvers (`dns_nameservers 1.1.1.1 8.8.8.8 9.9.9.9`, short DNS caches) so a broken host resolver (Mac wake from sleep) does not break runs; the egress-proxy healthcheck does a real CONNECT to a public host; navigation uses `gotoWithRetry` (3 tries, transient errors only); the worker probes proxy + CONNECT to the job host (5 s) before creating a runner. Rebuild the proxy after editing it: `pnpm runtime:up` (builds). Diagnose with `pnpm doctor`.

## Form filling

- `src/worker/automation/greenhouse-filler.ts` fills Greenhouse: hosted boards and `/embed/job_app` (`job-boards.greenhouse.io`, `boards.greenhouse.io` and the `.eu` variants) plus company career pages with a numeric `gh_jid` (https only). On a company page it only reads (finds the board in the `#grnhse_app` iframe or an embed URL in the document, else clicks the page's own Apply once and waits for the iframe), then goes to `job-boards(.eu).greenhouse.io/embed/job_app?for=<board>&token=<gh_jid>` (`greenhouse/embed.ts`); no board (like any adapter that cannot find its form) = the agent loop takes over. Other URLs go to the agent loop (AI filler v2); only the local fixture pages (`isFixtureUrl`: http, single-label host) still use the stub (`createSelectFiller`).
- Flow: open the job URL, hand off on a visible CAPTCHA or login wall, find the form (clicking the page's own exact-text "Apply" / "Apply Now" / "Apply for this job" control only if the form is not there yet), read every field with ONE in-page `evaluate` (`greenhouse/enumerate.ts`, Zod-validated in the worker), map each field with the pure `src/domain/form-field-mapping.ts` from `CandidateAnswers` (`src/domain/candidate-answers.ts`: resume + non-EEO preferences), fill, upload the stored resume as an in-memory payload, then stop.
- Hard rules: the agent NEVER submits UNLESS the user switched automatic submission on and the gate passes, and then only through the `SubmitActor`s ("Automatic submission"); the fillers themselves never do, and with the setting off nothing does. `GuardedActor` (`greenhouse/actions.ts`) is the only code touching the page and offers only fill, selectOption, check, setInputFiles, clicking a `role=option` of a react-select, and the Apply control; no generic click, no key presses, selectors containing "submit" are refused. ONE exception, explicitly approved by the user: during a user-approved tailored resume swap only, `ResumeSwapActor` (constructed only in `resume-swap.ts`) may click Greenhouse's "Remove file" button on the resume group (exactly one match) to bring the file input back. The run always ends in a `FINAL_REVIEW` handoff whose `isResolved` is read-only (URL contains `/confirmation`, or the page says "Thank you for applying" / "application has been submitted"). CAPTCHAs and logins are handed off, never solved (the one exception for logins: "Workday account vault").
- Unknown or unfillable REQUIRED fields (essays, consents, anything the mapper cannot answer, a fill that did not stick, a field that times out) are collected into ONE `UNKNOWN_FIELD` handoff; optional unknowns stay blank. Each field action has its own timeout and degrades to a human handoff instead of failing the run. Select/radio answers must be an option the form offers; salary, relocation, start date and work authorization are answered only when the matching preference is set.
- Screening rules: "18 or older" answers Yes/No from is18OrOlder (reversed or bundled wordings go to the human). GPA comes from the most recent education entry's `gpa` (plain number, at most 5.0, validated by the profile form) and picks the range containing it (a shared boundary takes the higher range); blank goes to the human. Preferred coding language matches by name, keeping C, C++ and C# apart, and is never treated as a spoken-language question. Option choice for GPA and coding language is pure (`src/domain/saved-choice.ts`); comboboxes go through `GuardedActor.pickComboboxBy`. Age and GPA are never put to the model.
- Help text (`domain/field-help.ts`, `automation/field-help.ts`): the description / hint / `aria-describedby` under a question is read in one extra look by all four fillers and X-ray (published Greenhouse `description` too) and kept as `help` on the field, the report, ask and deck screens. Every agreement and private check reads it (`aiBlockReason`, acknowledgments, `consentTick`); "Affirmation / Attestation / Certification / Acknowledgement / Authorization and ..." titles are never the model's, learned or an ordinary rule's. A heading label (no "?", 7 words) with exactly one question in its help is answered by that question's rule under the preamble guards, shown "Read as". Help never grants an agreement: binding wording makes a text box the user's, and at-will / arbitration and other bundled terms stay theirs.
- Work authorization status lists that name citizens (`domain/work-status.ts`): a saved US citizen takes the one "citizen" (or "citizen or permanent resident") option, else the user's; never the model, masked in reports. A "can you currently commute to <other city>" question is the user's (NEEDS_YOU with its choices; office attendance may be typed inline). Greenhouse lists left to the user are read once (at most 8) so their choices show inline.
- EEO/demographic fields are not touched (`eeoDefaults` is not read by the filler); required EEO questions go to the human.
- Disability form signature (CC-305, every filler; user-approved; `domain/disability-signature.ts`, `automation/disability-form.ts`): its Name and Date boxes (never Employee ID) are filled only with the e-sign permission (`autoESign` + saved name), recorded EEO consent, and a disability question this run filled from the saved answer (a chosen decline counts). Otherwise blank / the user's, and no ordinary rule, past answer or AI fills them. A box belongs to the form by Lever's `eeo[disabilitySignature*]` names, Workday's self-identify step, or the CC-305 wording around or above it. Date = today in `user_settings.overnight_time_zone` (default America/New_York). Reported as `AUTO_ACK` electronic signature with `signed: true`; never kept for replay; automatic submission holds the form.
- Agent loop: a radio group with no question whose options are the disability choices is named as that self-ID question (`refine.ts`); boxes the site names `disability_signature` / `disability_date` (JazzHR) are the disability form's own, never an ordinary rule's.
- Rules come first and are deterministic; the optional model pass afterwards is described under "AI step". Never log values, resume content or profile data. Per-field outcomes (`greenhouse.field`, `greenhouse.summary`) are logged by label only (whitespace-collapsed, capped), never values; `NO_OPTION` failures add `optionsSeen`/`optionsSample` (page option texts, capped), never the wanted value.
- Settle and refill: after the form appears the filler waits (bounded, a timeout means "continue", logged as `greenhouse.settle {settled}`) for load state `load` then `networkidle`, plus ~1s, because React hydration can wipe inputs typed too early (`boundedWait` in `greenhouse/settle.ts`; timings are options). After the fill stage ONE read-only re-enumeration finds FILLED fields whose value is gone and refills each once through `GuardedActor` (`greenhouse.refill {count}`), then a final read-only check; a field still lost is `DEGRADED:NOT_STUCK` (and flagged to the human if required). Outcomes logged per field are the final state.
- Education/country/location: the mapper fills Country (US spellings become "United States", options matched by contains, so "United States +1" works), School, Degree (normalized to option hints such as "Bachelor's Degree"), Discipline and start/end month (full names) and year, all from the most recent education entry. School accepts the option with the best significant-word overlap (>= 0.6, one word set must contain the other), otherwise the human. "Location (City)" types "City, Region" and clicks a suggestion containing the city; with no suggestion the text stays and a required field goes to the human. "Locate me", "Add another" and "Autofill my application" are never clicked.
- Common application answers: `candidate_profiles.common_answers` (jsonb, `commonAnswersSchema`, migration 0005; profile form section "Common application answers") stores authorizedToWorkUS, needsSponsorshipNow/Future, residenceState (full name, `src/domain/regions.ts`), referralSource, pronouns, inOfficeOk (`remote_only`/`hybrid_ok`/`onsite_ok`), is18OrOlder (yes/no; never store a birth date) and preferredCodingLanguage, each `null` = not set, plus `languages` (up to 10, default none). The worker loads it with the profile (scoped by user) into `CandidateAnswers`; the mapper answers sponsorship (now vs future), US state/province, referral source and pronouns only when set (alternates tried in order), else the field stays a human handoff. Spoken-language questions (not programming languages or proficiency level) are answered from `languages`: every matching box of a checkbox group or multi-select, the first language for a single choice, a comma-joined list for text; no match goes to the human. Office-attendance yes/no questions are answered from inOfficeOk (five-day/fully onsite: Yes only for `onsite_ok`, `hybrid_ok` goes to the human; relocation questions use the relocation rule). A "working model" question naming no model is Yes only for `onsite_ok`, else the human. Office, working-model and relocation willingness are never put to the model. "Are you currently an X employee?" (also "with X or any X subsidiary") is No only when no current or most recent employer matches X (`companyKey`), else the human; "have you previously applied" is the human's unless `noOutsideApplications` settles it; neither goes to the model. Graduation-term confirmations ("I confirm my graduation date is Fall 2026 or Spring 2027") are answered by rule from the latest education end date (Aug-Dec Fall, Jan-May Spring, Jun-Jul Summer), before the AI step; ranges, months or a missing date go to the human. EEO fields are never touched by these answers.
- Saved ranked preferences and dates (`src/domain/saved-answers.ts`): `commonAnswers` also holds `offerDeadline`, `locationPreferences` (max 5), `openToAnyLocation` and `engineeringInterests` (max 6). "First/second/third" office or engineering questions take the Nth distinct option of the saved ranking, computed from the option list alone (so they never repeat); only `openToAnyLocation` lets remaining offices fill a gap. Start-date dropdowns take the option whose range holds `preferences.earliestStartDate` (text boxes get "January 4, 2027"); a passed offer deadline goes to the human. These comboboxes are picked from the full list without typing, and ranked choice questions are never put to the model.
- One-time screening answers (`domain/saved-screening.ts`, applied by `mapAcknowledgment`, so every filler): `commonAnswers` also holds `usCitizen`, `citizenshipCountries` (max 3, `domain/countries.ts`), `heldH1B`, `nonCompete`, `futureOpportunities` (talent community only, never marketing) and `noOutsideApplications` ("Have you previously applied" is No only when set and no other application of this user has that `companyKey`; else the human's). Restricted-country questions are answered only when every saved citizenship is outside the list. Rules only, unset or unclear = the human. These are stored as PLAIN jsonb (not encrypted like EEO; that would need a storage change), so keep them out of the AI, logs, diagnostics, report values (`isPrivateScreeningLabel`), the submit verifier ("[filled]") and learned answers.
- `residencyAfterCitizenship` (/setup, "Residency"): answers "since your most recent citizenship, did you become a permanent resident elsewhere"; the export-licensing "citizenship or permanent residence, whichever was obtained last" is the one saved citizenship only when this is saved No. Same private handling. "Eligible to begin employment immediately" is Yes only when authorized and no sponsorship is needed. A previously-applied question naming another company also checks the user's applications to the employer.
- "Are you a U.S. person ... meaning a U.S. citizen, ...?" is Yes by rule only for a saved citizen; negated, bundled, clearance or foreign-country wordings, and "no" or unset, are the user's. Never the model.
- Other people's details (`domain/other-party.ts`): a name, email, phone, address, link, job or school box about a referrer, manager, reference, relative, emergency contact, or an employer's or school's contact details never gets the candidate's own (optional blank, required = the user). The same applies to home and contact boxes inside a work-history or school section when the field carries `section`.
- Street address (`domain/home-address.ts`): address line 1, line 2 and county are asked on /setup ("Where you live"), stored sealed in `setup_answers.sealed`, and typed only into the candidate's own address boxes. Never sent to the AI, logged or learned; `***` in run reports, "[filled]" to the verifier. A suggestion box must offer the street in the saved city, else the user.
- Worked there before: "have you worked with us / at X before" and "are you a current or previous X employee" are "No" when no saved job matches the company (`employerName` for "us"); a match is the user's, even with a saved "No".
- Pay: "desired / expected pay" and "pay requirements" use the saved salary; current or past pay is never filled.
- Referral source (`domain/referral-source.ts`): the saved value and its synonym group, "Other" last. With none saved, choice fields only are answered from where the job was found (`db/screening-facts.ts`: SimplifyJobs = job board, else company website; never "Other"). A LinkedIn-bridge link counts as company website.
- Other deterministic fixes: Phone Device Type = Mobile/Cell; a masked phone box that does not stick is retyped once as national digits; relocation options are matched by meaning; "Github or portfolio" fills from profile links; a short GPA/link textarea may be filled by rules.
- A box with only a connector ("to", "and", "-") beside it has no label: it is the other half of the box before ("Salary Range (minimum)" / "(maximum)"; `refine.ts withPairs`). A label under 2 letters or a lone connector never reaches the model (`isMeaninglessLabel`). The saved yearly figure fills the minimum, the maximum only when required; a "salary type" list takes the one yearly option by rule. A bare "Postal" box is the ZIP.
- Rules from the dated history (`domain/experience-answers.ts`, never the model): "years of experience" naming no technology (distinct months of all jobs; under 12 = "Less than 1 year"; flagged to check) and "highest level of education" (in progress = "... expected <month year>"; a list asking for a COMPLETED level is never given an unfinished one). "Did a current X employee tell you" is never the model's; optional = blank, required = "No" only with a saved non-referral source.
- Comboboxes: before opening one (and after listing its options) the actor blurs the focused combobox so a menu left open cannot cover the next field (no key, no click); listing retries once on timeout.
- Known gaps: comboboxes whose options are only known after opening (e.g. "how did you hear" as react-select) go to the human; the in-page enumeration is tested only against a fake DOM and has not been run on real Greenhouse pages.

### Ashby (`src/worker/automation/ashby-filler.ts`, `ashby/`)

- `jobs.ashbyhq.com` over https only. It navigates straight to `<job url>/application` (no tab clicks; the earlier description visit to the posting is one try, capped at 10 s; `ashby.timing {postingMs, formMs}`), then the same blockers, settle, fill, verify-and-refill-once, ONE `UNKNOWN_FIELD`, `FINAL_REVIEW` flow as Greenhouse, with `ashby.field` / `ashby.summary` logs of the same shape. Questions are `[class*="fieldEntry"]` containers (`ashby/enumerate.ts`).
- `AshbyActor` (`ashby/actions.ts`) is the only code touching controls and allowlists by the element's `type`: nothing `type="submit"` is ever acted on ("Submit Application" AND the resume's "Upload File" button). Resume goes in by `setInputFiles` on the Resume entry's file input, never the "Autofill from resume" box. Yes/No: clicks the `type="button"` `button[data-option]` of that question and verifies `aria-pressed`. "Current Location": real keystrokes, suggestions resolved via `aria-controls`, one unique "City, State" prefix match.
- Answered: system/contact/link/school fields, work authorization, relocation (preference set), pronouns, degree level, sponsorship "None" (only when both now and future are saved as no), "how did you hear" (saved source, never a catch-all "Other"), spoken-language checkboxes, consented EEO (on a combined race/ethnicity list, a declined Hispanic answer with a saved race is left blank). Never answered by rules (the AI step below may draft essays): essays, internship count, checkbox groups `domain/checkbox-groups.ts` does not know, and Graduation Date (the resume stores YYYY-MM and a day is never guessed).
- Confirmation is Ashby's success container, or success wording once the form is gone. Built from markup inspected on one Notion posting and tested against a fake DOM; not yet run by the worker on the live site.

### Lever (`src/worker/automation/lever-filler.ts`, `lever/`)

- `jobs.lever.co` / `jobs.eu.lever.co`; goes straight to `<posting>/apply`. Same blockers, one `UNKNOWN_FIELD`, `FINAL_REVIEW` (thanks page) flow, `lever.field` / `lever.summary` logs. Resume is uploaded FIRST, then saved values overwrite Lever's "auto-read" prefill, with one verify-and-refill pass.
- `LeverActor` (`lever/actions.ts`) is the only code touching controls and refuses buttons and anything submit-typed (cookie Accept/Deny and `#hcaptchaSubmitBtn` are submit buttons). Location: types "City, State", clicks the suggestion starting with it, requires hidden `selectedLocation`. EEO selects only with consent. Never answered by rules (the AI step below may draft textareas, never clearance or consents): textareas, clearance, checkbox groups (except saved pronouns and languages), consents.
- Built from a described real posting and checked against local fixtures; not yet run on the live site.

### AI filler v2 (agent loop)

`src/worker/automation/generic-filler.ts`, `generic/`. Every job page no adapter claims, and the fallback when a Greenhouse/Lever/Ashby adapter cannot find its form (`FormNotFoundError`, `form-not-found.ts`; that fallback agent has no adapters, so it cannot loop). Code acts; rules and the model only choose answers.

- Loop (max 40 steps, max 12 model calls per page, plus `AI_MAX_CALLS_PER_RUN`): snapshot, deterministic rules (resume first), model for what is left, one allowed click, repeat until the page to review. Ends in a `FINAL_REVIEW` handoff ("Everything is filled. Review the application and press Submit yourself."); `SUBMITTED` only after a handoff, when a confirmation has replaced the form.
- Keep going, ask once: required fields left on a page do not stop the loop when the site lets Next through (`agent.deferred {count}`, a run step). It asks on the page only when Next is rejected, a submit control is beside it, or Workday parsed extra entries; otherwise ONE `UNKNOWN_FIELD` at the end lists them by page, then walks back by the site's Back / step links to read what was filled (`classifyClick` "back": only while returning, never submit-like).
- Self-check before Next (and in the adapters before the handoff, `self-check.ts`): every written value is re-read, refilled once, else `NOT_STUCK`; a known format complaint is rewritten once from the saved value (`domain/field-format.ts`, never adds information). Log `agent.selfcheck`.
- New tabs (`tabs.ts`): the run's page always speaks to the current tab. Only a tab an allowed click opened is followed, on the same origin, an adapter URL or a known ATS / account site; sign-in / OAuth windows and other sites (LinkedIn, Indeed) stay the user's. Old tabs close at the end.
- Never the application (`scan.ts`): chat / assistant widgets (Oracle ODA, Olivia, Intercom, Drift, Zendesk, a "chat" / "assistant" box of at most 4 fields, "Ask me ..." boxes) and job-alert, talent-community, newsletter and search boxes (their own form or wrapper, never past a resume upload). Nothing in them is a field, a click, a send control or a dialog. A closed "Apply" dropdown is opened, then only the menu's exact "Apply" / "Apply Now" / "Apply manually" is pressed (`apply_menu`); help links never.
- Widgets (`generic/widgets.ts`, `GenericActor` only, element inspected first): date boxes (typed in the shown shape, else the calendar's prev/next and day, max 24 months), range inputs by `fill`, star buttons, contenteditable by `fill`. No keys, no drag events; uploads only by `setInputFiles`.
- Radio / checkbox groups are one field named by their question, never by an option's word; a label is never an input's name or id, and generated ids count as no label.
- Snapshot: `generic/scan.ts`, ONE evaluate, Zod-validated (250 fields with section/required/filled/options/invalid, 120 buttons/links/tabs tagged `data-applyos-aid`, validation messages, cookie banner, review heading, iframes, password, CAPTCHA). Hidden, honeypot and header/nav/footer fields are left out. Labels never fall back to a role or placeholder word ("textbox", "Select", "Total 0 file selected"): label, ARIA, nearby text, the wrapper's label element, placeholder, else "Unlabelled field N on this page" (never sent to the model, learned, grouped or fixed inline). Hidden file inputs behind custom upload zones are read (`zone` resume/cover from the surrounding text) and filled by `setInputFiles` only; the resume is the one that names it, else the single unnamed document upload. Same-origin iframes are not read in place: the agent opens them.
- Label resolution also follows `aria-labelledby` chains and the field wrapper's legend/label/`formLabel`; placeholder words ("Select", "Search", "textbox") are never a label.
- Clicks: `generic/clicks.ts` `classifyClick` is the only allowlist, whatever the model proposes: the page's own Apply/Start/I'm interested (only while nothing is filled; on a Workday tenant with a vault also "Apply Manually"), Application tabs, Next/Continue/Save and continue/Proceed/Review, "Add" for education/experience while the profile has more entries (the new fields are answered by the model, not by the latest-entry rules), and a cookie banner's Reject/Necessary only/Close. Never: submit/send/finish/complete/confirm/pay, sign in/up (Workday's two buttons are clicked only by `workday-auth.ts`), social login, Accept/Agree, or a type=submit that is not a Next wording. Links are followed only same-origin or to a known ATS host (`urls.ts`; adapter URLs are re-dispatched); another domain is the human's. Field controls go through `GenericActor` (`GuardedActor` plus per-element inspection; no Enter/Tab, uploads only by `setInputFiles`).
- Model (`generic/model.ts`, WRITE provider, Groq as fallback): gets the candidate context, job description and a snapshot of at most 250 elements / 12k chars with NO field values, only unanswered fields that pass the `ai-answer` blocklist (never EEO, consents/acknowledgments, salary, clearance, attestations) and the page's controls. Replies are Zod-validated per action: unknown id, a value that is not an exact option, or an unsafe draft is refused.
- Acknowledgments and signatures: only the rules, from the user's opt-ins (`mapAcknowledgment`); the model never sees them.
- Human: sign-in/sign-up (`LOGIN_REQUIRED`, loop continues on resume; iCIMS, Taleo and SuccessFactors get one such handoff first, and so does Workday without a vault key or off `*.myworkdayjobs.com`; see "Workday account vault"), CAPTCHA walls (one beside a form is left for the submit), LinkedIn and Indeed (never filled or clicked), unknown required fields (one handoff per page before Next; resolved when another page shows or on resume), custom widgets. After a rejected Next the site's messages go to the model once, then to the human once. An emailed one-time code may be entered by the "Verification inbox".
- Identifier-first sign-in (`domain/sign-in-page.ts`: account name and "remember me" only, plus sign-in evidence), and any page on a sign-in host: `LOGIN_REQUIRED` at once, in the loop and X-ray (`SIGN_IN`). Nothing is typed, ticked or pressed there. Afterwards, if nothing is filled and the landing page has no fields, the job URL is reopened (`MAX_RETURN_ATTEMPTS`; Workday tenants keep their own flow).
- Logs: `generic.field`, `generic.summary`, `ai.field`, `agent.step {n, page_state, actions, clicked, outcome}`, `agent.summary`; never values, prompts or page error texts.
- `generic/browser.test.ts` and `shadow.browser.test.ts` (imitation pages) run it on a real Chrome DOM (skipped without Chrome; `CHROME_PATH`); not yet run on a live job site. Not handled: closed shadow roots, cross-origin iframes of unknown hosts.
- Open shadow roots: every in-page read goes through `generic/dom.ts` (`installDom` first; flattened tree, closed option lists skipped). Labels may come from the component host or a slot. A component button declaring `type="submit"` is a submit; its "+ Add" is left to the user. Pick-only selects (`menu`), autocompletes (City types "City, Region", one unique suggestion) and yes/no buttons or ARIA radios (`choice`) are driven by `GenericActor` only.
- Uploads: photo inputs never get a file; an "Easy Apply" / autofill upload is used only when it is the only one. Resume-first pages (hidden input beside "From Device") use `setInputFiles`; only if no way on appears is that exact-text control clicked once, with the native chooser cancelled. A password-creation page hands off as `LOGIN_REQUIRED` with its own message.
- Repeated work / education panels (`generic/refine.ts`): fields carry `entry {section, index}` and a label suffix like "(Work Experience 2)", are answered from the saved history only (`workday/rules.ts`), never the candidate's contact details, learned answers or the model.
- No form, or stuck on page one: the handoff's event metadata has `reasonCode` `NO_FORM` / `STUCK_FIRST_PAGE`; `agent.no_form` / `agent.stuck` log counts only.

## Setup answers, permissions and question bank

`/setup` ("Never ask me again"), `/setup/permissions`, migration 0030. Owner-scoped, masked in demo mode (read only there).

- Catalog (pure `domain/setup-catalog.ts`): each question has example wording, input and store (`commonAnswers`, `preferences`, `setup_answers.facts`, or `sealed`). Matching is `domain/setup-questions.ts`: anchored whole wordings only; negated, reversed, bundled or unclear ones stay the human's. Unset is never "No". Rules only; these wordings are blocked from the model (`isSetupFactQuestion`). A new entry needs a mapper test.
- Never add a question for: SSN or ID numbers, birth date or age beyond 18-or-older, health or disability, criminal history, drug tests, salary history, passwords, references' contacts. EEO stays in the profile.
- Clearance level is AES-256-GCM encrypted (`lib/setup-crypto.ts`, EEO key ring; `db:encrypt-eeo` rotates it) and private screening data: never in AI, logs, report values or learned answers.
- "No clearance" saved answers "do you have / hold an active or current ... clearance" (clearance words only; "If yes..." tail allowed) with No / None by rule; obtaining, eligibility and citizenship wordings are not that question, and a real clearance keeps the narrow wordings.
- `facts.livedInUsThreeOfFive` ("lived in the United States for at least 3 of the past 5 years"): those numbers only, unset = the user's.
- A profile form opened before a `/setup` write is refused (`profile_version`, `guardProfileSave`).
- Permissions (`domain/permissions.ts`): terms, accuracy, typed-name signature, talent contact, arbitration (the same `autoAcceptArbitration` field). Each off by default, separate, dated by the server. `demographics` (only its own switch, never `terms` / `autoAcknowledge`) ticks the box consenting to processing of voluntary demographic-survey answers, matched as the whole label (`isDemographicConsentLabel`, `DEMOGRAPHIC_CONSENT`), even inside the EEO section; it never changes a survey answer and account creation never uses it. `autoAcknowledge` keeps covering accuracy until the user splits them. Background/credit/drug checks, non-compete, marketing, recording/note-taker consent and offers are never offered. SMS has no permission switch: only the /setup question below answers it.
- `privacyGate` (own switch, implied by nothing): the agent loop may press a privacy notice's "Consent & Continue" (exact wordings, `clicks.ts privacyGate`, `GenericActor.consentToPrivacy`) when the pop-up is about privacy and nothing else; once per page, never Decline, never the X-ray look. Off or unclear = handoff `PRIVACY_NOTICE` ("Agree to the site's privacy notice first"). It adds no auto-submit gate reason.
- Texting (`domain/texting.ts`, `facts.textsOk`, "May employers text you about your application?"): rules only. No answers every permission-to-text question; Yes only recruiting texts (calls, automatic dialing, marketing, third parties, any matter, future jobs = the user). Bundled with terms / privacy / certification, or reversed = the user. A lone box is ticked only for a limited wording and a Yes.
- Gate, additionally: no automatic submit of a form with a typed signature or arbitration acceptance, or an accuracy certification beside any AI answer.
- Question bank (`question_bank`, `domain/question-bank.ts`): scrubbed label, kind, options, ATS/host, counts, how it ended. Never values; EEO, secrets, codes, signatures and personal-data labels are skipped. Fire-and-forget, 180 days, 1000 per user. Catalog links can be removed on `/setup` ("This isn't the same question") and are not re-linked; a linked wording still has to pass the intent guards.

### Real-site behaviour

- Replayed (prepared) answers that will not go in give way to the rule's answer in all four fillers; the candidate's email and phone come from the profile, never from a rules-origin replay.
- **Parked answers must pass today's rules** (`domain/replay.ts`, `follow-up-step.ts replayed`): a model's is dropped when `aiBlockReason` (with help) or the draft checks refuse it now, or it is a work status; a rule's only goes back where today's rules answer the field; follow-up gates apply, and an unmarked "you" row does not count as typed there. What the user typed always stays.
- Next: a page's signature is address without query plus field names and kinds. The same form served back with the same required fields empty is a rejected Next. It is pressed again only if something new was filled, at most twice per signature.
- Entry panels also come from indexed ids (`workHistory.x.0`), a "Delete/Remove this ..." button and `div` headings, even a single one. "Current position" is answered by rule from the saved job; language levels and current position are never the model's.
- Div comboboxes (react-widgets) are pick-only menus; a covered radio is clicked by its own label; a masked date box is typed digit by digit; tag inputs (need Enter) are skipped when optional; one resume upload per page.
- Page swapped under a read (redirect, SPA): every filler reader goes through `steadyRead` (`automation/steady-read.ts`: settle, read again, 3 tries, abort-aware). Reads and in-page shims only, never a write, click, upload or submit; a click that loses the page to its own navigation counts as made and a re-scan judges it. The agent loop drops its decisions for a page that was replaced while being filled.
- Block pages (`domain/block-page.ts`): never reloaded, retried or worked around. Handoff `SITE_BLOCKED`, parked at once, "Blocked by the site", main action opens the posting in the user's own browser.
- **"Filled" only when it is** (agent loop `notReady`, `domain/ready-check.ts`): `FINAL_REVIEW` needs (1) a field filled in this run, or by the user after a handoff, (2) no enabled Next beside no Submit, (3) no dialog over the page without a filled box or a send button, (4) a control that could send it (an "Apply" link, or "Apply" beside nothing filled, is the way in) or the site's review page. Else `STUCK_FIRST_PAGE` / `NO_FORM` / the dialog's scrubbed heading; a Next whose click never landed is never followed by "done". A model's "final review" never stands against a Next with nothing to send.
- A dialog offering to send a code ("Send", ADP): `LOGIN_REQUIRED` "The site wants to send you a verification code first". ApplyOS never presses Send; once the code box shows, the inbox rules apply.
- A posting's upload is not a form: matching tools are left out of the scan (by their label too), and a page of only uploads beside an "Apply" link is a posting.
- A parked or waiting `FINAL_REVIEW` with 0 filled fields is never "Ready to submit" / "The form is filled" (`domain/ending.ts`), nor counted among filled forms.
- Chrome permission prompts (location, notifications, camera, microphone) are denied over CDP on every connect (`automation/permissions.ts`; the session must stay attached).
- A resume upload's own "fill out the application with my resume" tick is taken out before the upload (`GenericActor.untick`, exact wordings only) and the saved jobs are added instead.
- Field questions are read whole up to `MAPPING_LABEL_MAX` (2000, `domain/label-cap.ts`; in-page scans repeat the number); logs and stored report labels stay short. A label within 10 characters of the cap is treated as possibly cut by `ackAllowed`.
- Covered checkboxes: an input that takes its own click (even see-through, on top of its label) gets a plain `check()`. A label holding a link is clicked only on a textless drawn part that is not in or under the link, never on the link.
- Labels: punctuation alone ("*") is not a label; a field's own error message is not part of it; wrappers that add no text or control do not count toward the climb to the question above (Rippling).
- Fields that leave the page mid-fill (a Country change) are dropped after two re-reads and the new ones answered; country goes in first.
- A free-text street box with no matching suggestion keeps the user's own line if it survives blur with no error; a suggestion that differs is never picked.
- A menu choice that fails other than for want of an option (redrawn, covered) is read again and tried once more. A typed date that the calendar cannot confirm gets one slower look. A closed, empty `aria-hidden` flyout is no dialog.
- **The loop never presses a send control**: `classifyClick` and `GenericActor.clickControl` both refuse submit wordings, links included. A link saying exactly "Submit (my) application" with an empty / "#" / javascript address is the send control when no button is (`submit-button.ts`). A "Next" that cannot be pressed beside a send control, with nothing required left, ends at the review; a finished form beside a visible CAPTCHA says "Tick I'm not a robot, then submit". `generic.click_failed` names the control and the cause, and such a Next is given 3 s, not the driver's 15.
- Referral source: with a saved source the form does not offer, the job's real origin is used before "Other", flagged "check" (never referral, career fair or university).
- Coding language: several versions of one language, saved name without a version = the newest.
- Workday date parts are typed by keys without clicking the input (a display div may cover it), read back from value / aria / display; one click on what shows there, then one more try.
- Lever disability signature "Name" / "Date" are optional while the disability question is blank or declined, unless the box itself is `required`. Signed only as in "Disability form signature".
- Greenhouse company pages: `gh_jid` comes from the queued link too (redirects drop it), the embed is awaited ~25 s, and `FillerContext.boardHint` (`processors/board-hint.ts`, shared job lists) stands in for a page that shows no board.

## Verification inbox

When a job site emails a code or link during a run, the worker finds that one message in the user's own Gmail and carries on. It is the user's personal mailbox: privacy limits come first. Off unless connected ("Verification inbox" on `/profile` Automation); off or not connected = behaviour as before.

- Connection: IMAP to the constant `imap.gmail.com:993` (TLS, worker only, direct, library logger off) with a Google app password. `mail_connections` (migration 0031, one per user): address, password envelope under the `VAULT_ENCRYPTION_KEY` ring (own AAD: purpose + user id; rotated by `db:encrypt-vault`), enabled, status. No key = unavailable. The password is never returned to the browser. "Test connection" is a `mail-test` job on the `resume-tailor` queue; status codes only. Demo mode: masked, read only.
- Reading (pure `domain/verification-mail.ts`, `worker/mail/`): connects only while a run waits for a code or link; `EXAMINE`, `BODY.PEEK`, never marks, moves or deletes; mail from 2 minutes before the wait, every 7 s for at most 4 minutes. Envelope and headers first; a body only when the sender passes: the page's registrable domain or that ATS's sender domains (a constant map, none checked against real mail), plus Gmail's own topmost `Authentication-Results` showing aligned dkim or dmarc pass. A shared ATS message must name the company or tenant. Newest wins; two candidates = the user's.
- A code is 4-8 characters beside code wording. A link is https, one verify / confirm / activate link on the run's host or that ATS's known hosts; no redirects elsewhere. It opens in the run's own browser (a new tab, through squid), never by a server fetch.
- Never: password reset, sign-in alerts, interview or offer mail, Google, banks, free-mail senders, and anything described (page or email) as proving a person is applying. Greenhouse security codes, SMS and authenticator codes are the user's.
- Run flow: the handoff's `mail` request (`worker/processors/mail-verification.ts`) is looked for while the run waits, with a "Checking your email..." note. Typing on the form or in the live view stops the look. Found = the wait ends and the filler acts (never while the human drives): Workday verification carries on as if Resume was pressed; a code goes only into a page asking for nothing else (one box or 4-8 single-character boxes), then only a Next / Verify / Continue / Confirm button of that form. 2 codes per run at most; a rejected one is the user's. Not found = the wait says so, then pushes or parks as usual (the push waits for the look).
- The auto-submit gate is unchanged: the run still counts as handed to the user.
- Privacy: senders, subjects, bodies, codes, links, addresses and passwords are never logged, stored, put in events, reports, timeline, diagnostics, snapshots, learned answers or sent to AI. Logs: `mail.lookup {outcome, ms, checked}`, `mail.use {outcome, kind}`, `mail.test {outcome}`.
- **Greenhouse's security code step** (after Submit is pressed; `domain/security-code.ts`, `automation/security-code.ts`, read-only): the user's alone. Never read from mail, typed, stored, or offered as an inline / deck / ask question (the enumerator skips the boxes). Seen after ApplyOS's press or while the user presses it, the page, ready page and push say "Greenhouse emailed you a security code. Type it on the page and press Submit."; no Submit of ApplyOS's, and the browser is not parked by the hold rule while it is asked.
- Not verified against real Gmail or real ATS mail. Only INBOX is searched (not Spam). A tenant mailing from its own domain stays the user's.

## Workday account vault

Workday (`*.myworkdayjobs.com`) needs a candidate account per company. The user approves each one; after that ApplyOS signs in itself. Off without `VAULT_ENCRYPTION_KEY` (web app AND worker), and then Workday behaves as before.

Rules (never weaken):
- Nothing is created without the user's tap: the wall is handed off as `WORKDAY_ACCOUNT` ("Create a Workday account for <Company>?" on the live page and review card: "Create it for me" / "I'll sign in myself"). The action (`approveWorkdayChoice`) is owner-scoped, takes the tenant from the handoff event's metadata (never the browser) and sends `CREATE_ACCOUNT` / `USE_SAVED_ACCOUNT`; the worker checks the signal's user and tenant again.
- `WorkdayAuthActor` (`automation/workday-auth.ts`, constructed only there) is the ONLY code that types into a password field, and only on the account's exact https tenant host (`workdayTenantHost`: one label, optional `wdN`, `myworkdayjobs.com`, default port). It needs exactly one email box and one exact "Create Account" / "Sign In" control in the password form (which may not post to another origin), may click the one link switching between those two forms, and ticks a required terms box only under `autoAcknowledge` (never arbitration, marketing and the like); otherwise the box and the button are the user's. Errors leaving it are codes only: Playwright messages can quote what was typed.
- CAPTCHAs are the user's. So are verification emails and links, unless the user connected the "Verification inbox". After creating, the run waits ("Check your email to verify the Workday account, then press Resume"), then walks back from the job URL to the wall and signs in; success = ACTIVE.
- "Almost done" handoffs (terms box / CAPTCHA before Create Account) start with `Almost done: ` (their own push and a highlighted note on the card). Resumed with the create form still showing (`isCreateAccountFormShowing`) = no sign-in and no status change; asked again up to 3 times, then the user's sign-in. A failed sign-in right after this run's own creation, still PENDING_VERIFICATION, asks to verify once more before NEEDS_USER.
- Prepared applications parked on the wall keep the card. A tap (`getPreparedWorkdayPrompt`, tenant from the event metadata) stores the choice in Redis (per user, application and tenant; 2 h; read once; no Redis = the tap fails) and reopens through `resumePrepared`; "I'll sign in myself" only reopens.
- Sign-in presses are capped at 2 per run. A rejected sign-in or creation = `NEEDS_USER` and an ordinary handoff; NEEDS_USER and PENDING_VERIFICATION accounts are only used after the user taps. An unverified-account message keeps PENDING_VERIFICATION. ACTIVE accounts sign in with no handoff.
- After any sign-in the loop goes back to the job (Workday tends to land on Candidate Home, `/userHome`): the run's job URL, else the first page seen on that tenant, same tenant host and https only, then Apply -> Apply Manually again. A later landing on `/userHome`, or a signed-in non-job page (`inspectWorkdaySession`: user menu, Sign Out, Candidate Home; read-only), does the same. `MAX_RETURN_ATTEMPTS` 2 per run, then `WORKDAY_MESSAGES.returnFailed`. "Continue Application" / "Resume Application" is clickable only on a tenant with a vault account. A sign-in that looks FAILED while the page shows a signed-in candidate counts as OK.
- The password is never logged and never in the AI, run reports, diagnostics, timeline, events or signals (`processors/workday-run.test.ts` dumps every table and log to check). The only way to read it is `revealWorkdayPassword`: the ApplyOS password again (Better Auth `verifyPassword`) every time, 5 tries per 15 min, fails closed without Redis, hidden again after a minute.
- The auto-submit gate is unchanged; a run with an account handoff is human-touched.

Data: `workday_accounts` (migration 0020), unique per (user, tenant host): email, AES-256-GCM `password_envelope` (own key ring `VAULT_ENCRYPTION_KEY` / `_PREVIOUS`, AAD = user id + tenant; `lib/workday-crypto.ts`), status, timestamps. The row is committed BEFORE anything is typed. Passwords: 20 crypto-random characters with all four classes. `user_settings.workday_alias_email` overrides the profile email for new accounts. Rotate: move the old key to `_PREVIOUS`, set a new one, `pnpm db:encrypt-vault`. A lost key means lost passwords (reset on Workday). UI: "Workday accounts" on `/profile` (Automation); Delete removes only ApplyOS's copy.

### Workday application pages (`automation/workday/`)

The agent loop on a `myworkdayjobs.com` tenant (`WorkdayActor` = `GenericActor` plus widgets; the scan adds `widget`, `entry`, `step`, `busy`):
- Handled: dropdown buttons (pick, verify the button text), prompt/multiselect boxes (saved value, one category level, pill verified; Enter ONLY in a prompt box that cannot submit a form), MM/YYYY date spinbuttons (a day is never guessed), phone boxes (device "Mobile", country code, extension blank).
- My Experience: resume upload first, then every saved job and school (`CandidateAnswers.history`) is written over the parser's guesses, panels matched by company/school name, "Add" up to the profile's count. Nothing is ever deleted or removed; extra parsed entries are left and flagged. Entry fields never use learned answers or the model.
- Questions use the ordinary rules, AI step, learned answers. Self-identification only from consented EEO answers; the terms box only under the acknowledgment opt-in. Ends at FINAL_REVIEW on the Review step; Submit is never pressed by the loop. `workday.page {step, filled, needsYou}` logs counts only.
- Still the user's: verification emails (without the "Verification inbox"), CAPTCHAs, the self-identify ID (name and date too unless signed, see "Disability form signature"), street address (the profile stores none), a school or prompt value the tenant does not list, skills, languages, certifications and websites sections, uploaded-twice or wrong extra entries.

Built against imitation markup (`data-automation-id` names, the `click_filter` overlay; `workday/fixtures.ts` for the whole flow); not yet run on a real Workday tenant. A social-first wall (Google / LinkedIn / "Sign in with email") counts as the sign-in wall (same `WORKDAY_ACCOUNT` card); `workday-auth.ts` clicks only the exact "Sign in with email" control, once, to show the form, never a social button.

## Real failures: pop-ups, uploads, history questions

- Welcome pop-ups (`clicks.ts isDismissControl`, kind `dismiss`): only the close control of an overlay covering the page with no field, CAPTCHA, or consent / privacy / terms / cookie / sign-in wording and no other real choice. At most 2 per page; the X-ray look may press it too.
- A resume "automatically fill out / autofill / prefill" upload is left alone when a real resume upload exists (`isParserUpload`); a posting's "match your resume" upload is never the application.
- Workday: yes/no and travel-percent / pay-range dropdowns go through the deterministic matcher; `generic.field` `NO_OPTION` logs `optionsSeen` / `optionsSample` (never for EEO or private questions).
- Legal and government history (debarment, government service or retention, procurement, conflicts, outside work, lobbying, litigation, investigations, dismissal, violations) is `aiBlockReason` "HISTORY": never a model's or the intent classifier's; the user's own answer is learnable. /setup asks government (civilian) work, debarment and other paid work; unset is never "No".

Live rerun:
- A phone box holding only a dial code or under 7 digits is empty (all four readers); a ten-digit number keeps the widget's "+1". A star beside a label (or CSS) makes it required.
- A rejected Next: each field with the site's message is written once more from the saved value, then named in the handoff. A final review never says "all filled" while a field shows an error, and offers no Submit.
- `preferredCodingLanguage` is read as an ordered list (commas, slashes, and/or, &): the first that fits one option.
- Grid comboboxes (Oracle `cx-select-input`, role=row/gridcell under aria-controls): longer wait, delayed write-back. A ZIP suggestion must start with the saved code and name the city (county on a tie). Address lists log only their shape in `optionsSample`. Built without real Oracle markup.
- Travel: never an option above the saved percent, exactly one. "GED or high school diploma" is Yes only from a school / college entry. Computer Science has menu synonyms. "relative(s) at X" uses the saved fact.
- A "(Day)" part required only by the question's mark, with "N/A" offered, is left blank.
- Eyes stops asking for the run after 2 unanswered calls (`eyes.help_off`).

## AI step

Fill and flag: an accepted answer that is not high confidence goes in with `flag: "check"` on its report entry ("Check this" chip; an auto-submit gate reason). The adapters also offer OPTIONAL unanswered fields (`optionalForAi`: never EEO, about-others or "anything else" boxes). The agent loop refuses low confidence.

Fields the rules leave `NEEDS_HUMAN` (required ones only, plus Greenhouse/Ashby dropdowns that failed with `NO_OPTION`) can be answered by a model in the adapters; the agent loop (above) asks its own way, about optional fields too. Off, with behaviour unchanged, unless `GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY` or `OLLAMA_MODEL` is set.

Order per field: parked answer, rules, **rules via intent**, learned answer, **equivalence match** (only when a saved or past answer matched no option), then this AI step. Rules stay the only source of answer values.

- **Intent classifier** (`domain/question-intent.ts`, `worker/ai/intent.ts`): for required questions NO rule speaks about (`rulesRecognize`; a rule that declined is never reclassified), one FAST call per page names which rule's question it is (fixed enum). The rules are then run with that intent's canonical label; their guards apply, and `canonicalLabel` refuses negated or reversed wordings, other countries, other people, a missing keyword, and another employer. Sent: labels, kinds, option texts only (no values, candidate data or job text). Never sent: EEO/self-ID, secrets, codes, signatures, agreements, clearance, pay, textareas, follow-ups, ranked choices, labels quoting contact details, Workday entry fields. Cached in Redis 30 days by hash(label, kind, options), value = intent only; calls count against the caps; Redis down = none. Report entries carry `intent: true`. Log `ai.intent` (counts).
- **Equivalence picker** (`domain/option-equivalence.ts`, `worker/automation/equivalence-step.ts`): first a deterministic match (punctuation, leading Yes/No, yes/no sentence polarity), then one FAST call per page with only the saved answer and the options, for `MODEL_RULES` (referral source, office, relocation, employer yes/no, phone type, degree, discipline, school, country, state, languages). Never EEO, citizenship, H-1B, non-compete, work authorization, sponsorship, age, GPA, salary or contact details; learned and parked answers are matched deterministically only, never sent. Accepted: an offered option, high confidence, and code agrees (polarity, degree level, school, country, state, language). Report entries carry `matched: "equivalence"`. Log `ai.equivalence` (counts).
- Without an AI provider both model calls are off; the deterministic matcher still runs.

- Drafts the honesty checks refuse (`UNSUPPORTED_*`) get ONE more WRITE call per form, all together, naming what was wrong; the same checks apply (the agent loop: one per page, counted against the same caps). So does a draft that cannot be typed as it is (`UNUSABLE_DRAFT`). After a second refusal, what is left of the draft without the refused sentences is written with `flag: "check"` when it is still an answer (`domain/draft-repair.ts`), else the field is the user's. A draft over the length limit keeps the whole sentences that fit, also flagged.
- Providers (OpenAI-compatible Chat Completions, plain fetch, 30s timeout, 2 retries on 429/5xx honouring Retry-After up to 30s): choices go to Groq (`AI_FAST_MODEL`, default `openai/gpt-oss-120b`), essays to Gemini (`AI_WRITE_MODEL`, default `gemini-3.8-flash`). A missing key or a failure moves to the next configured one (the other, then `gemini-3.5-flash-lite` on the same Gemini key as `gemini-lite`, then OpenRouter, then Ollama). Free allowances are per model: Gemini 3.8 Flash's runs out after a few forms, the lite model's is far larger, but it writes less well, so it never goes first. All fail = the field goes to the human; the run never fails because of the AI. Free-tier model names get retired: a `code: HTTP_ERROR` on `ai.field` usually means the model or key.
- A required written question the model is asked and cannot answer from the data (declined, or refused by the checks) is the user's with the note "ApplyOS doesn't know this about you. Answer it in a sentence or two." (`UNKNOWN_ABOUT_YOU`, `domain/fill-report.ts`); it stays answerable inline. The model is never asked to say what the candidate lacks.
- One call per form (`runAiStep`): all eligible choice fields of a page go in ONE FAST call and all essays in ONE WRITE call (job description once; a lone essay uses the single-question prompt). Chunks: at most 20 choices or 10 drafts, and within `GROQ_TPM` when Groq is tried first (`chunkByBudget`; ignored when the context alone is over it). Replies are keyed by short ids and validated per item (the kind comes from our question, never the reply): a bad item goes to the human, the others apply. A chunk that fails as a whole (no provider or an unreadable reply) is asked again field by field while the caps allow. The agent loop already asks once per step.
- Limits: local pacing per provider (`GROQ_RPM` 30, `GROQ_TPM` 6000 counting chars/4 + max tokens, `GEMINI_RPM` 10), `AI_MAX_CALLS_PER_RUN` (25) and `AI_DAILY_CALL_CAP` (600 per user per UTC day, about what the free plans allow together, Redis, also counted per provider). Form filling (`createSession(..., "FORM")`) may use all of it; everything else (tailored resumes, letters, briefs) stops at 60% (`OTHER_SHARE`, `lib/ai-quota.ts`). When a limit stops the AI, the handoff message says so (`usage().capped`, `AI_LIMIT_WORDS`). A batch counts as one call per chunk. Retries count. Redis down = no calls.
- Network: calls come from the WORKER, which already has internet access on the compose `default` network (like job sync), so they go out directly, not through squid (which is a deny-list for the runners, not an allowlist). The allowlist is in code: provider hosts are constants (`worker/ai/providers.ts`), https, redirects refused; only `OLLAMA_BASE_URL` is configurable. Compose maps `host.docker.internal` for Ollama on the host.
- What may be asked and believed is pure code (`src/domain/ai-answer.ts`). Never asked: H-1B, non-compete, citizenship/nationality, talent-community opt-ins (saved answers only), EEO/self-ID and age, consents/attestations/signatures/arbitration/background check/notetaker, lone checkboxes, clearance, compensation, contact details and links, start dates (a rule uses `preferences.earliestStartDate`), office / working-model / relocation willingness, current-employee and previously-applied questions, one-time codes, citizenship/export control, and work authorization, sponsorship, relocation or previous-employer questions when the profile has no saved answer. A choice is accepted only if every string equals an offered option and confidence is not low; a draft is at most 150 words (and `maxlength`), with no placeholders, contact details or foreign links. A draft also passes the tailored resume's honesty checks (`domain/draft-claims.ts`): a technology (shared vocabulary) or number the candidate's own data does not hold, or a sentence naming a job or internship with a technology its bullets do not show, is `AI_BLOCKED` (`UNSUPPORTED_TECH` / `_NUMBER` / `_ATTRIBUTION`) and goes to the human. Drafts also may not claim a way of working the candidate's own bullets, projects, impacts or summary do not show (`domain/draft-circumstances.ts`: remote / distributed / async teams, time zones, safety- or mission-critical, leading or mentoring people, on-call, scale, startup or enterprise customers, agile, stakeholders, cross-functional, awards, open-source contribution, hand-off documentation; wishes and statements about the employer are not claims; saying what the candidate has NOT done or lacks, or that they worked on-site, in person or alone, IS one and needs their own data to say it), nor call a degree held before its end month has passed (`UNSUPPORTED_CIRCUMSTANCE` / `UNFINISHED_DEGREE`; cover letters too; the prompt states the same). Patterns, not proof. Choice answers are not checked.
- Sent: name, city/state, summary, education, experience, skills, projects, links, saved common answers, company and role. Also the technologies, projects and impacts from `resume_facts`. Never: email, phone, street or postal code, salary, EEO answers, cookies or passwords. Saved spoken languages are part of the common answers. Essay requests also carry the job description when one was captured. Page text is treated as untrusted.
- Job description (`worker/automation/job-description.ts`): only when the AI step is on, read-only, one `evaluate`, capped at 8000 characters, held in memory (no table has a column for it), never logged (only `<ats>.description {found}`). Greenhouse hosted boards: the container above the form (no whole-page fallback, so bare embed pages give none); company pages: read before going to the embed; Lever and Ashby: the posting page is visited before `/apply` or `/application`. Sent with essay calls only, not choice calls (Groq token budget). A failed read never fails the run.
- The model never touches the page: answers go through `GuardedActor` / `AshbyActor` / `LeverActor` with the same read-back and one refill (`worker/automation/ai-step.ts`). Still never submits.
- Logs: `ai.field {label, kind, outcome: AI_FILLED|AI_DRAFT|AI_DECLINED|AI_BLOCKED|AI_ERROR, provider, code?, stage?, step?}` (`AI_TIMEOUT` = the model; `APPLY_TIMEOUT` = the page, with stage `options`/`apply`/`refill` and step `open`/`type`/`poll`/`click`; a combobox menu that is open but still loading gets a second wait, when listing as when picking) `ai.batch {fields, chunks, provider, outcome: OK|FALLBACK|FAILED}` per kind, and `ai.summary`; never prompts or answers. The handoff's event message lists the AI-written labels and the live view shows it.

## Eyes (the page as a picture)

`worker/automation/eyes/`, pure half `domain/visual-check.ts`. Given to every filler as `ctx.eyes` by `withEyes` (index.ts); a new filler passes `eyes` to `finalCheck` / `selfCheck` and may call `before` and `rescue`. Never throws; unknown = as without it.

- **Local check, no AI** (part of the self-check): crops of written text and pick fields. A visual oddity alone must not stop a filled form:
  - HARD (`INVALID`, `ERROR`: the site objects, and did not before our fill): refill once; still there = NOT_STUCK. Needs the look from `before`; a message already there, or a form-wide banner, never counts.
  - SOFT (blank / unchanged box, placeholder or another offered option, a menu over it, turned red, an objection with no look from before): written again only for plain text boxes and native selects (never a custom picker), and never makes it lost. While the DOM holds the answer the field stays FILLED with `flag: "check"` (auto-submit waits).
  - More than a third of a page's checked fields SOFT (4+ checked) = the check is not believed there: SOFT ignored, `unreliable: true` logged.
  - A DOM read that disagrees behaves as without Eyes. Radios and checkboxes: error states only. Budget 0.5 s before filling + 0.5 s after per page.
- **Vision help** (`VISION_HELP`, default true; needs `GEMINI_API_KEY`, the only provider asked): a required field that ended NO_OPTION / NOT_STUCK / TIMEOUT / unanswerable widget, an unread "Select..." dropdown (agent loop), no way on, no form. The model gets a masked crop with numbered marks and returns a mark and an action, NEVER a value or coordinates. Values are the caller's; code re-inspects and acts through `GenericActor` (`pickFromMarked`, `fillText`) or `classifyClick` / `isSubmitControl`. 3 tries per field, 6 calls per run, inside the AI caps. A filled field gets `flag: "check"`.
- **Privacy (never weaken):** crops only; painted on the image (the DOM is never changed): filled controls, pills / chosen marks, text matching the candidate's data or shaped like an email or phone, images, frames, canvases, closed components. The paint is checked pixel by pixel and the measurements must not move around the screenshot, else nothing is sent. Never with a password / code box or CAPTCHA on the page, EEO / signature / ID / sign-in wording in the crop or label, on a block page, LinkedIn or Indeed. Images are never stored or logged. Limit: candidate text that is not on the profile and not in a control is not recognised.
- Logs: `eyes.check {checked, mismatched, unreliable?}`, `eyes.help {label, outcome, widget, tries, provider}`.
- Tested on imitation pages with a fake model only (`eyes/*.browser.test.ts`).

## Automatic submission

Opt-in per user (`user_settings.auto_submit_*`: enabled default false, daily cap 10 (1-50), allow AI essays, blocked companies/board slugs, max 100; "Automatic submission" on `/profile`). Flow: `application-run.ts`, at a `FINAL_REVIEW` handoff that carries `submit` (the adapter that filled the form), calls `worker/automation/auto-submit.ts`. With the setting off, or on any failure, it is the ordinary handoff (with the reasons added when on), except that a run nobody has touched is parked at once when every gate reason is the user's to deal with.

- A user's own `SUBMIT_NOW` tap ("One link, done") uses the same Submit actors, claim-before-click guard, screenshots and `SUBMIT_UNKNOWN` rules; its row is `submissions.auto = false`, and needs neither the setting nor the cap.
- Gate (`domain/auto-submit-gate.ts`, pure, fail closed): setting on; no required field left, failed or empty on a re-read of the form; every AI choice at confidence `high`; no answer reached through the intent classifier or the equivalence picker (those wait for a human look); AI drafts only if allowed; no visible CAPTCHA, login wall or validation error; company/board not blocked; under today's cap (UTC, counts presses, confirmed or not); this attempt never handed to the user (a human-touched form is the human's); no earlier press on this application; resume upload confirmed; self-ID answers only from consented values; never LinkedIn/Indeed. Confidence lives on in-memory report entries only (`reportEntry` drops it). The agent loop asks the model for it only when the setting is on.
- Verifier (`worker/automation/verify-form.ts`, `domain/verify-form.ts`): one FAST-provider call under the usual caps. Sent: the AI step's candidate facts, company, role, and `{label, value}` of what would be submitted; self-ID and passwords left out; email, phone, address, pay and files as `[filled]`. No model, timeout, unreadable reply or an oversized form = "Couldn't double-check the answers" = no submit. Never log prompts or replies. It needs an AI provider key: without one nothing is submitted.
- Submit: `GreenhouseSubmitActor` / `AshbySubmitActor` / `LeverSubmitActor` / `GenericSubmitActor`, constructed only in `auto-submit.ts`. Exactly one submit ACTION or nothing ("One link, done", finding the button). ONE click, never retried. Then up to 30 s for the adapter's confirmation; none, a CAPTCHA or form errors = `AWAITING_HUMAN` `FINAL_REVIEW` ("Tried to submit automatically but the site needs you: ..."). CAPTCHAs are never solved.
- Double-submit guard: `claimSubmit` (`db/submissions.ts`) commits a `submissions` row BEFORE the click (run still RUNNING, setting on, cap, unique per application). From then on every move to FAILED (reaper, startup recovery, shutdown, timeout, cancel) is recorded as `SUBMIT_UNKNOWN` ("ApplyOS may have submitted this — check your email before retrying") by `transitionApplication` itself, nothing but the USER can queue it again, the retry needs the "I checked" box, and it is never auto-submitted again. A confirmed press whose status was not written is moved to SUBMITTED by recovery/reaper.
- Evidence: full-page JPEG (quality 60, max 1.5 MB) before the click and after confirmation, under `submissions/<userId>/<applicationId>/<attempt>-{before,after}.jpg`, served by the owner-checked signed `/api/files` route. No "before" screenshot = no submit. The maintenance job deletes files after 90 days; the rows stay (they are the guard). `gate_snapshot` holds reasons and labels only.
- With job-feed auto-queue ALSO on, a matching job can be applied to with no human step at all.

## Submit lock

One switch for test rounds (`user_settings.submit_lock`, off by default, "Submit lock" on `/profile` > Automation; migration 0038). While it is on nothing is sent, whoever asks. Wordings in pure `domain/submit-lock.ts`, reads in `db/submit-lock.ts`.

- ApplyOS's own presses, a tap or automatic: `claimSubmit` refuses with `locked` inside its transaction, on the same row lock the switch writes, so nothing claims after the switch is saved. `submitOffer`, `userSubmit` and `autoSubmit` check it earlier only to say why (automatic submission becomes the ordinary handoff). Any new way to press Submit must go through `claimSubmit`.
- The site's own button in the live view: the gateway treats every session of a locked user as VIEW (`effectiveMode`, fail closed: anything but a known "off" is locked). It reads the lock when a session opens, on every status message (the switch publishes one per live run) and on its poll, so an open CONTROL session loses control. The UI hiding "Take control" is only a courtesy. This also means no sign-ins or CAPTCHAs by hand while locked.
- Filling, answers given in ApplyOS, parking and overnight mode go on as usual. The "Submit locked" pill (`SubmitLockPill`) shows the whole time. Anyone signed in can turn it off; that asks first.
- **Asks first**: "Submit" (ready page and live view) is a `window.confirm` naming the company; `submitNowAction` refuses a call without `confirmed`. "Take control" asks once per visit where there may be a form to send (`controlNeedsConfirm`), because a click on the site's own Submit cannot be intercepted.
- **Which device** (`submit_presses`, `db/submit-presses.ts`, `domain/submit-press.ts`): a confirmed Submit tap is recorded before the run is asked, and the gateway records one row per CONTROL session that really sent input. Kept: a coarse device name, the session id and when it signed in; never the user agent or an address. Shown on the live page's submission panel, also for an application sent with the site's own button. It names a browser, not a person: two people or programs using the same signed-in browser look the same.

## Prepared applications

A run never waits on an absent user: it saves its place, closes, and the next job starts. A prepared application never expires.

- State: FAILED + `failure_code = 'PREPARED'` (no new status: the CHECKs, the retry edge and the submit guard already fit). `transitionApplication` still turns it into `SUBMIT_UNKNOWN` when a `submissions` row exists, and `park()` in `application-run.ts` refuses first. Never park, checkpoint or return with a `submissions` row.
- Table `prepared_applications` (migrations 0013, 0033), one row per application: field labels still needed, gate reasons, `human_touched`, `auto_eligible`, the tailored resume on the form, `checkpoint`, `waiting` (labels only), and `answers`: AES-256-GCM with the report key ring, bound to user + application. Without `EEO_ENCRYPTION_KEY` no answers are stored, nothing returns by itself, and reopening fills from the profile.
- Capture (`domain/prepared.ts`): the read-only rechecks during the wait, one more read when parking, plus report entries for earlier pages (never a masked or cut value). Never kept: EEO, age, passwords, files, lone checkboxes, consents, attestations, signatures.
- Replay: "Open & finish" (`resumePrepared`, FAILED -> QUEUED as USER) or an automatic return. Both use normal capacity limits and are not charged to the daily run cap. A return is a FRESH browser that fills the form again from the start, quickly, up to the saved place: a site session cannot be frozen (say so in copy). Fillers get `ctx.prepared(question)` and use it BEFORE the rules (choices must match a current option), falling back to the rule answer if it will not go in. New fillers must call it. Replayed answers are reported as whoever wrote them (you, AI, rule). A box about another person (`isAboutAnotherParty`) keeps and replays only the user's own answer.
- **Who typed it**: a parked answer is "you" only when the user typed it (`typed`: an inline answer, or a change seen after they had the keyboard); a page read never says so. ApplyOS's own values keep their source line (`was`), else "Filled by ApplyOS last time"; only a `typed` one reads "you typed it earlier". Old untyped "you" rows equal to today's rule answer count as rules (`demoteRuleCopies`).
- Submission is unchanged: only a live page and the user's tap, or auto-submit with its gate. Nothing is submitted from a parked state. A reopened or returned run is auto-submitted only if `auto_eligible` (no human ever had the form, every answer rule-made, no AI or double-check reason; once false it stays false), and then the whole gate still applies.
- **A finished form is never lost.** At FINAL_REVIEW, "I'm done, resume" with no confirmation on the page hands nothing back: the same wait goes on (`onResume` in `wait-for-human.ts`), with one AWAITING_HUMAN note (metadata `notSubmitted`, rewritten only when it changes) naming empty required fields and page errors. It counts toward no cap. If the user may have pressed Submit (they had control at FINAL_REVIEW) and the run is then lost, it is kept with "check your email" wording, never restarted.
- UI: `/review` lists prepared ones by ending, ready first; buttons on `/applications` and the live page; "Posting closed" when the job feed closed every posting with that URL. One unread `notifications` row (`kind = 'prepared'`) carries the count; not emailed, and not raised for a run whose "Ready" / "needs you" push already went out.
- Retention: the row is deleted on submit and on discard (discard = `CANCELLED`); answers are dropped after 30 days (maintenance job) and the application stays prepared.

### Never wait

- One rule, pure `domain/hold-policy.ts` `shouldPark`: after a handoff the browser is kept for `user_settings.keep_open_seconds` (default 45, "How long to keep a form open for me" on `/profile`); fast lane or a run the user opened, at least 3 min. Form changes and live-view input restart it; a mail lookup or submit holds it. While the user is present (live view connected, or the question / live / ready page in use: `viewerKey`, set by the gateway and `components/presence`) it holds up to `park_after_minutes`. The same rule for every handoff reason, walls included.
- Older settings: `park_after_minutes` is now that presence cap (saving the new control raises it to match, never below 10); `free_slot_after_minutes` is only read to map an unset `keep_open_seconds`.
- At once, with no grace: overnight mode (unless attended), `SITE_BLOCKED`, a drain, and with automatic submission on when every gate reason is the user's (`onlyTheUserCanFix`; no human involved, not reopened, not fast lane, key present).
- Without the EEO key the form is held up to `park_after_minutes`, since nothing typed could be kept.

### Comes back by itself

- Pure `domain/auto-return.ts`; rows in `db/returns.ts`. A park records what it asks (`recordWaiting`). When every asked question has something to answer it (inline fix, answer groups, learned or setup answer, permission, X-ray answers, approved cover letter, consent box) and at least one is new, `maybeReturn` queues it (FAILED -> QUEUED, actor SYSTEM, metadata `autoReturn`, `applications.auto_return`). Answered in the last 10 min = priority just behind fast lane.
- Triggers: the answering Server Actions call `returnAnswered` (`lib/return-answered.ts`); the run itself after it parks; a 60 s worker sweep for everything else. The row is locked, so concurrent answers queue it once.
- Never: a `submissions` row, a discarded or closed one, sign-in / CAPTCHA / Workday account / blocked (those say "Open it when you're ready"), more than 4 returns per application per 24 h. A question that comes back unanswered after a return means the site did not accept it: the user is told and it never returns for it again.
- UI: "Answered. Finishing it now" / "Finishing in the background". One "Ready to submit" push per returned application (`applications.ready_pushed_at`).

### Never lose

- **Checkpoint**: after each page and each user answer (and before a handoff) the run writes its answers, needs, notes, tailored resume and report to the same encrypted row (`checkpoint = true`). None after a Submit press.
- Pure `domain/recovery.ts`: a run lost before any Submit press (automation error, timeout, runner or worker lost, shutdown, network) starts again from the checkpoint in a fresh browser at most twice per chain (15 s, 2 min), then is PREPARED with everything kept. A run lost while waiting for the user is parked. Reaper and startup recovery use the same path (`processors/park-lost.ts`). Network and runner-start retries (`run-failure.ts`) are separate. An X-ray batch test run that fails is parked, not restarted.
- With Submit on record none of this applies: `SUBMIT_UNKNOWN`, never restarted or returned.
- Workday and the verification inbox behave as for any run: a return signs in again with an ACTIVE account; nothing is created without a tap.
- A parked question does not return just because an update or crash interrupted the run; it waits for its answer (or "Open & finish").

### Endings

`domain/ending.ts` derives one of four for Review, Applications, the live and question pages; statuses and failure codes are unchanged, old rows need no migration: **Ready to submit**, **Needs an answer**, **Needs you to sign in or pass a check**, **Can't be done here** (blocked, closed, already maybe submitted, failed), each with one sentence and one action.

## Proof before Ready

A form is "Ready to submit" only with a proof of THIS attempt in which everything is proven (`domain/proof.ts` `isProven`). No proof = "Filled, not checked yet" / "Open & check". Migration 0035 (`form_proofs`).

- Check (`worker/automation/proof.ts`, all four fillers, before a FINAL_REVIEW handoff): a fresh read-only enumeration, twice about 1 s apart, plus the generic scan: every required field holds a real answer, ApplyOS's own answers still hold, no validation message, no dialog, no Next (greyed counts), a send control or review page. 5 s bound; failed = "Couldn't double-check this form". One refill of ApplyOS's answers through the guarded actor, else one UNKNOWN_FIELD naming the fields. After the user had the keyboard only presence and errors count. Agent loop pages are counted as Next leaves them.
- Stored: counts and scrubbed labels only; owner-scoped (`db/form-proofs.ts`); read only for the current attempt; dropped when the form changes. New code that changes a form must reprove or delete it.
- A picture starts just above the first form field when a long description sits above it.
- Pictures (`proof-picture.ts`): personal data like question crops (`proofs/...`, same sweep, never logged or sent to AI, absent in demo mode). EEO areas are painted on the image; none with a password, code, ID-number, birth-date or CAPTCHA showing. A failed picture never affects the proof.
- The picture is taken viewport by viewport (`fullPage` screenshots over CDP move a headed page's layout); the scroll position is put back. Over 12 MP it is scaled down. Only the boxes to cover and the page size are compared (2 px, one retry), else no picture. Every attempt logs `proof.picture {outcome}` (TAKEN or why not; code only). Limits: a sticky header can hide a row at a slice edge; width past the viewport is cut off.
- **Floor** (`domain/application-like.ts`): a form is an application only if the candidate is on it (name, email, phone or resume) on some page of the run; else `NOT_APPLICATION`, never "filled" or Ready. New fillers read those fields in the proof.
- Submit tap and auto-submit require a current full proof (fail closed). Never write "Ready" on a screen, push or ending without one. Any new filler must call `proveBeforeReady`. Log `proof.check` (counts).
- Limits: unread custom widgets = not proven; pages the user advanced themselves are not counted; the stub filler has no proof; not run on live sites.

## Degree lists and the prepared card

- A degree list holding two degrees of the saved level (profile says only "Bachelor's") is the user's at once: nothing is typed to find out, no matcher or model picks (`domain/degree-choice.ts`), the report entry says "Your profile says Bachelor's. Which one is it?", and "Save this for next time?" writes the named degree to the matching school with no replace question. A list that was not read at mapping time is still searched.
- Native selects (`domain/select-choice.ts`, `GuardedActor.selectOptions`): the options are read again right before every write (focus only; a late list is waited for; `GuardedActor` and `LeverActor`), and nothing is written when none is a safe match (`NO_OPTION`). This covers education-panel entries, which used to write "Bachelor's Degree" and time out. The agent loop also reads an empty select before mapping it. A select drawn over by a styled box with no control of its own is still scanned when its label is visible.
- A prepared card says each thing once (`domain/prepared-card.ts`): title, sentence, extras not already in them; "If you pressed Submit" only when something was filled and it is not a notice or a first-page wall. The question-page link shows only with an open question.

## Inline fixes

"Needs you" items are answered in the Review panel instead of in the browser.

- Eligibility is pure (`domain/inline-fix.ts`), checked by the panel, the Server Action and the worker: a required NEEDS_YOU / FAILED text, textarea, url, email, tel, date, select, radio, combobox or checkbox group with a unique label. Salary, start date and links are the user's to type (links https only; email, phone and date are format-checked; none of these become learned answers or go to the AI). Never EEO/self-ID, age, passwords, files, signatures, consents/attestations/arbitration/background check, CAPTCHAs, bare "Name" / "Date" signature-block labels (never learned, grouped or forecast either), lone checkboxes, yes/no button pairs, citizenship/export control, security clearance, or anything else `aiBlockReason` blocks (names, ranked choices...). Exception: the candidate's own GPA, street address, ZIP, past-employer details (in a work panel) and preferred coding language may be typed (`isOwnProfileFact`), still never learned or sent to the AI.
- Choices: the option texts are stored on the report entry (`options`) at the handoff; without them the input is text and must equal an option on the page.
- Waiting run: `submitInlineFixAction` (owner-scoped, label must be pending) sends `FILL_FIELD`. `processors/field-fix.ts` re-checks user, attempt, status and eligibility, refuses while a CONTROL session had input in the last 10 s (`controlInputRecent`; 15 s on the stored time, which the gateway writes at most every 5 s), then calls the handoff's `fillField` (`automation/field-fix.ts`): find the field by the report label among the adapter's own enumeration, write, read back. The entry gets `fix` FILLED / FAILED / BUSY and a run step. Lever's location box and Ashby's suggestion boxes cannot be filled this way (they need other clicks) and report FAILED; yes/no button pairs get no input at all.
- Prepared application: the answer is saved into `prepared_applications.answers` (`db/inline-fix.ts`, origin "you", key required); the form is then human-touched and never auto-submitted.
- A filled or saved answer that passes the learned-answer rules is also saved as a learned answer.
- **Change an answer**: FILLED / AI entries get "Change" (Review panel, ready page "Answers to check"; never in demo mode), through the same path and guards. `changeFix` = the rules above for an answered field, required or not; `answerFix` (open or answered) is what the action and worker accept. The input starts from the report value only when it is whole and unmasked (`prefillValues`). Choice entries keep their option texts. On a live page a checkbox group or multi-select is never changed (nothing is unticked or removed); on a prepared one a checkbox group can be. A failed change stays answered, with no value shown. A change records source "you", a run step, human-touched, and a learned answer when the rules allow.
- Any new filler must wrap its `run` with `withFieldFix`.
- **Lone consent box (user-approved narrow exception)**: on the question screen only, the user may tick ONE lone required checkbox of this one form. The whole wording is shown and needs an explicit "I agree - tick this box" each time. Pure `consentTick` (`domain/ask-flow.ts`), checked by the page, `tickConsentAction` (exact wording) and the worker; `fixField` also requires the box's whole label to be unchanged, then one guarded check of it. Never for arbitration, background check, signature / e-sign, waiver, self-ID or demographic-consent wording, or a wording that may be cut (those are the live view's). Never prefilled, learned, grouped, replayed again, or reachable by the AI; `submitInlineFixAction` still refuses every lone box.
  - On a prepared application the agreement is a one-time grant (`consent_grants`, `db/consent-grants.ts`): the label and exact wording encrypted, bound to user + application + next attempt, taken (deleted) by that run, ticked only if the page's wording is identical, expired after 24 h.

## Follow-ups, fake-filled boxes, contact questions, saving answers

- **Follow-up questions** (`domain/follow-up.ts`, `automation/follow-up-step.ts`): "If yes / no / so / other / applicable ...", "Please explain / specify ..." and bare detail labels after a yes/no belong to the question above, judged on its answer on this form. Unmet and optional = skipped with a `note` saying why; unmet and required = the user; met = only a rule for the child's own question, never the parent's Yes/No; unknown parent = required to the user, optional blank. Such labels are never learned, grouped, classified, matched or sent to the AI. All four fillers apply it. A quoted answer (`If you selected "Other" above`) is read too, and a panel field whose own words make it a follow-up is gated in the agent loop. Limits: nesting is judged by wording, not the DOM; Workday entry fields are not gated.
- **Fake-filled boxes** (`domain/empty-value.ts`): every reader (four enumerators, so self-check and required checks) judges "filled" with `isEmptyValue`: blanks, masks, date formats, "Select..." / placeholder options, bare "https://", short phone boxes, and an untouched zero in a required pay box are empty. A placeholder counts only when it is prompt-like or repeats the label, so a sample value that matches a real answer stays filled. In-page code sends `held`; the worker judges it.
- **Contact boxes** (`isContactQuestion`): a choice or checkbox question, or a sentence asking whether / do you / have you, is never filled as a name, email, phone, address or link; "@company" addresses ask about affiliation. Phone device type, country code and state / country selects are unaffected.
- **Save for next time** (pure `domain/profile-save.ts`, `db/profile-save.ts`): an unticked box on inline fixes, `/ask` and grouped answers. Nothing is remembered without the tick; replacing a different saved value asks first; hidden in demo mode. The server picks the store from its own report (profile, common answers, preferences, setup facts or sealed) and offers a setup answer only when the mapper reads it back as typed. A Yes to "sponsorship now or in the future" saves nothing (it does not say which). Never EEO, IDs, birth date, health, criminal or legal history, salary history, consents, signatures, passwords or employer-specific questions. Saving calls `returnAnswered`.

## Things in the way of a form

- **A resume-only pop-up** (`isResumeGate`: one file input, no other input or tick, no agreement / terms / sign-in wording, only upload or close buttons): its own input gets the resume once (`setInputFiles`, no click), the loop waits for it to close, then saved answers are written over what the site parsed and the form's own upload is filled as usual. Still open = the user's, saying so (`agent.resume_gate`).
- **A dialog over the form** (`coversTheForm`, `scan.ts` `covers`; also a large fixed layer over several fields): looked for before filling and when 2 field actions in a row fail. Nothing is filled or pressed under it. One that asks for agreement = `PRIVACY_NOTICE` "Agree to the site's notice first: <heading>" (the X-ray look stops the same way); the `privacyGate` switch still covers only a plain privacy notice. Once it is gone the same run fills the page, with a fresh actor.
- **A disabled Next with nothing required left**: with a visible CAPTCHA = `CAPTCHA` "Tick I'm not a robot", resolved when the button is enabled, then the loop presses it; without one the handoff names the greyed-out button. The CAPTCHA is never touched.
- "Press Submit yourself" is said only at `FINAL_REVIEW`.
- **Degree names** (`degreeName`): BS is "Bachelor of Science", never "Bachelor of Arts"; a level alone ("Bachelor's") with both listed is the user's.

- **Why an action failed** (`domain/action-cause.ts`): a failed field or click carries one code (TIMEOUT, COVERED_COOKIE / DIALOG / BACKDROP / MENU / OTHER, DETACHED, NOT_VISIBLE, STRICT, ACTOR_STUCK, OTHER) in `generic.field` / `generic.click_failed` and diagnostics. The driver's message is never logged.
- Our own page marks (`data-applyos-opt`, `-hit`, `-cal`, `-newopt`) are taken off with `dom.every`, closed lists included: a left-over mark names two elements. An element drawn anew under the same id keeps its `data-applyos-aid`.
- A cookie banner over a form is refused or closed (never accepted), once per page; also when it comes up mid-fill.

## Just the question

`/applications/<id>/ask`: one question per screen (phone first), the same view waiting or prepared. A phone opening the live page of a waiting or prepared application lands there (`PhoneAsk`, decided once on load; `?view=browser` keeps the full page). Entry points: Review rows (`UNKNOWN_FIELD`), Prepared "Answer", the "needs you" push when something is answerable there.

- Pure `domain/ask-flow.ts`: questions are required report entries left to the user or answered by them; controls come from `answerFix` (nothing is widened), else a plain reason and one button. Entries longer than the report label carry `wording`. Answers go through `submitInlineFixAction` as they are given. End: "Review and submit", "Continue" (RESUME), "Answered. Finishing it now" (a prepared one that returns by itself) or "Open & finish", then "Next job that needs you".
- **Field pictures** (`worker/processors/question-crops.ts`, one place for every filler, via the handoff's `focusField`): at an `UNKNOWN_FIELD` / `FINAL_REVIEW` handoff, one JPEG per open required field, at most 12 per attempt, 10 s in all; a failure never touches the run. Never of EEO, password, ID-number, CAPTCHA or sign-in fields or areas. They can show neighbouring answers, so they are personal data: `crops/<userId>/<applicationId>/<attempt>-<label hash>.jpg`, signed owner-checked `/api/files`, never logged or sent to AI, absent in demo mode; the maintenance sweep (`db/question-crops.ts`) deletes them once submitted, discarded or deleted, and after 14 days. No table.

## Live viewer

- Unexpected disconnect: a new single-use token and reconnect after 1, 2, 5, 10, 10, 10 s (`lib/live-reconnect.ts`), only while the run is live. Automatic connects are VIEW only: CONTROL always takes a tap.
- `components/live/live-screen.tsx`: status pill, Fit / 100% (100% clips and drags to pan), Full screen (Fullscreen API, else a fixed overlay with safe areas, for iPhone). The noVNC container stays mounted. Pure state in `lib/live-view-state.ts`.
- "Paste text" (CONTROL while AWAITING_HUMAN only) types the clipboard as keystrokes, no clipboard RFB message; line breaks and tabs become spaces so a paste cannot submit or move focus. Never logged.

### Live viewer on a phone

Touch screens (`pointer: coarse`) only; desktop keeps Fit / 100% / Full screen (plus Previous / Next field).

- The inline picture is a preview. A tap on it, "Open live view" or "Take control" opens a full-screen overlay sized to `visualViewport` (`live-screen.tsx`; top bar, one bottom bar, "More"). Demo mode: "Take control" does not jump there, and the overlay keeps a warning. CONTROL still always takes a tap.
- There noVNC draws unscaled (1280x800) under a CSS transform, and a touch layer above it takes every touch (`use-stage.ts`; math in `lib/live-gestures.ts`): pinch zooms, one finger pans and, past the edge, the same drag sends wheel steps; a short still touch clicks; long press and two fingers never click. Clicks and wheel go through noVNC's unpublished `_sendMouse` (`lib/novnc-pointer.test.ts` guards upgrades), which ignores them while viewOnly.
- Previous / Next step through the report's "Needs you" fields (`use-field-steps.ts`). Opening by a tap while waiting goes to the first. `FOCUS_FIELD` (label only) is the FOURTH user-approved exception to "read-only while AWAITING_HUMAN" (next to `SWAP_RESUME`, `FILL_FIELD`, `SET_COVER_LETTER`): the worker re-checks user, attempt, status and that the label is in this report (`processors/field-focus.ts`), finds it among the adapter's fields, does `scrollIntoView` and reads its rect (`automation/field-focus.ts`). Never a click, key, focus or write. The answer (rect in remote screen pixels, whether it is a password box) sits in Redis 60 s, keyed by owner; a field not found says so, or "another page" when most of the report is not on screen. Filled by the four adapters through `withFieldFix`; a new filler passes it too.
- Typing bar (`typing-bar.tsx`, CONTROL while AWAITING_HUMAN only): keystrokes, line breaks and tabs become spaces, Enter only from its own button, Clear = Ctrl+A then Backspace, masked for password fields and sign-ins. Never stored or logged.
- `components/live/phone-view.browser.test.ts` drives it in Chrome with touch emulation against a fake RFB server (`PHONE_SHOTS=<dir>` saves screenshots). Not tried on a real iPhone.

## One deck of questions

`/review/questions`: every open question of every waiting, prepared and read-ahead (queued, never run) application, each distinct one asked once. It is the only answer-many screen (`/review/xray` redirects to it); `/ask` stays for one application.

- Pure `domain/question-deck.ts` (cards, order, finishable jobs) over `db/question-deck.ts` `loadDeck` (owner-scoped, 200 newest). Sources: required NEEDS_YOU / FAILED report entries, and X-ray questions judged `ask` / `yours` (`queuedNew`).
- Merge: normalized label + kind family; choices offer what every form has (`domain/handoff-groups.ts` is now only these rules). None shared = every choice, and each form takes it only if the deterministic matcher finds one (`memberValues`), else it stays open for that job. Never merged: employer-specific, follow-up and "why / describe" questions, labels holding contact details, consent boxes, form-only, refused and corrected questions.
- **Fact cards** ("Your GPA", "Save and use"; `factFor`): different wordings answered by one profile or /setup place, only while it is empty. Saving is the action (no tick); then each open or parked form gets what the mapper would type (`formAnswer`). Not employer details, degrees or combined sponsorship.
- Never in the deck: EEO / self-ID, passwords, one-time codes, CAPTCHAs. What `inline-fix` refuses is "Do this one on the form" (sorted last). Lone consent boxes use `consentTick`, per form, exact wording.
- Order: jobs this card finishes now, jobs it appears in, closing soon, fit. "Finishes" = no other open card and the job is not stuck (wall, hidden field, refused answer, waiting for something other than `UNKNOWN_FIELD`).
- **Walls** (sign-in, check, notice, greyed button, or nothing to ask and not a finished form) are not cards: "Needs you on the site", grouped by host.
- A refused answer (`fix` FAILED, or `waiting.refused` / `returned` on a waiting run AND the user gave one: a fix or typed value on any attempt, or a saved setup / learned answer that was there when tried) comes back as its own card for that job, with this attempt's note, else "The site didn't accept your earlier answer."
- Covered now: a prepared job's NEEDS_YOU question with no note that a saved answer or rule settles (`readyNow`, the check a return uses) is not a card and does not count against "finishes". Kept: `readyThen` questions (the answer was there and did not go in), refused ones, and waiting runs (the open form still needs typing).
- Actions (`app/review/questions/actions.ts`): the browser gives a card id (hash of the key) and values; the deck is recomputed and everything goes through `submitInlineFixAction` / `tickConsentAction` / learned answers. Refused in demo mode. "Save for next time" stays an unticked box. Never submits.
- `FILL_FIELD` with `resume` (deck only): after the last open field of an `UNKNOWN_FIELD` wait is filled, the run sends itself RESUME. Prepared jobs return as in "Comes back by itself"; read-ahead ones are released. Limits and caps are unchanged.
- Entry: one banner on `/review` and `/review/batch` (`deck-banner.tsx`: "N questions would finish M jobs", plus jobs finishing by themselves).
- Push (`processors/deck-push.ts`): one "N questions would finish M jobs", only for a question not announced before, at most once an hour, not urgent (quiet hours). It replaces the "needs you" / prepared push of an `UNKNOWN_FIELD` stop when the user is not on that application (`viewerKey`); walls and Ready pushes are unchanged. An hourly maintenance sweep (10:00-20:00) sends what could not go out.
- Limits: not run on live sites; "questions coming up" (forecast) stays its own panel.

## One link, done

Paste a job link, get "Ready: tap to review" on the phone, submit with one tap.

- "Do it now" (ticked by default on the paste box of `/applications` and `/share`, including the LinkedIn/Indeed bridge) sets `applications.fast_lane` (migration 0023). Run jobs carry a BullMQ priority: 1 for fast lane, 2-10 otherwise from how soon the posting is likely to close ("Closing-soon priority"; a job with NO priority would go before both). Because jobs waiting for capacity sit in "delayed", a normal run also yields its turn while a fast-lane application is QUEUED (`domain/fast-lane.ts`, at most 10 minutes per queueing) and a fast-lane job rechecks every 3 s. A running form is never preempted. "Queue for tonight" clears the flag.
- A fast-lane run is not parked at once by overnight mode or the auto-submit gate: the user is waiting.
- Push: every `FINAL_REVIEW` handoff sends `readyMessage` (company and role, to `/applications/<id>/ready`), urgent only for fast lane. A fast-lane run parked with only the review left sends it too.
- `/applications/<id>/ready` (owner-scoped, `db/ready.ts`): fit ring, report summary with AI answers, tailored-resume verification badge, Submit / Open live view / Not now; "Open & finish" when prepared.
- Submit: offered only while AWAITING_HUMAN at FINAL_REVIEW, with a submit target on the handoff (event metadata `submitNow`), no earlier press and nothing required left. The action sends `SUBMIT_NOW`; the worker (`processors/submit-now.ts`, `userSubmit` in `auto-submit.ts`) checks owner and attempt, refuses while live-view input is recent, re-reads the form (required fields, CAPTCHA, sign-in, validation errors), then claim, screenshot, ONE click, 30 s confirmation. Confirmed = SUBMITTED with actor USER. Unconfirmed = stays waiting, never clicked again, ends `SUBMIT_UNKNOWN`. A refusal is an AWAITING_HUMAN -> AWAITING_HUMAN event note (labels and reasons only) the page shows.
- While the user holds the browser at FINAL_REVIEW the lead action is "Submit" (releases control, then `SUBMIT_NOW`) or, when ApplyOS cannot press it, "Press Submit on the page"; never "I'm done, resume". The worker waits out live-view input from just before the tap (at most 20 s) before its usual refusal.
- `submissions` is unique per application (any source), and every guard reads both kinds of row.
- Finding the button (all adapters, auto and tap): `worker/automation/submit-actors.ts` (in-page scan, open shadow roots) + `domain/submit-button.ts` (whole-text wordings, one ACTION in the filled form: duplicates take the last; other forms, newsletter, resume/feedback wordings, links, cookie/CAPTCHA never). Waits up to 5 s. "Couldn't find / greyed out / more than one" are separate reasons; a read-only look at the FINAL_REVIEW handoff (`SUBMIT_BUTTON_KEY`) makes the ready and live pages lead with the live view. Log `auto_submit.no_button` (scrubbed button texts).

## Live-test wordings (second round)

- Legal preamble (`domain/preamble.ts`): when no rule answers a whole label and it ends in its only question, `mapField` retries the rules on that question, unless the preamble could alter it (instructions, conditions, agreements, private subjects, another country). Rules only; labels, learned answers, reports and `aiBlockReason` keep the whole label. Page readers must not cut labels short before mapping.
- Referral second choice (`setup_answers.facts.referralSecondChoice`): after the saved source's synonyms, before "Other"; the equivalence picker may never pick a site the user did not use.
- Past employers (`/setup`, `facts.employers` keyed by `employerKey` = company + start date; `domain/employer-details.ts`, used by `mapWorkdayField`): address and reason for leaving per job, only as typed; addresses are `***` in reports, none of it reaches a model.
- Rules added: Town, city-and-country, graduation month/year (a day only if the label says which to use), schedule (Yes only when every named part is saved yes), household at a financial firm, minimum education (only "Yes", from a finished degree against `requiredEducation` of the captured posting). `aiBlockReason` also keeps these, self-ratings and coding-language choices from the model; `findPrepared` drops AI answers to anything now blocked.
- Clearance warning (`db/posting-warnings.ts`): the run notes that the posting asks for an active clearance; shown only when the user saved "none". Never blocks.
- Tailoring retries an unusable reply on the same provider once, then the others; a waiting run never sleeps out a rate limit (`AskOptions.maxPaceWaitMs`).

## Answer audit rules

- A saved yes / no is never reported as an agreement: in `reportEntry`, marketing and background-check wordings, texting and screening questions, and any "No" stay FILLED `saved_answer` with the value. Such entries are still not changeable inline, replayed or shown to the screening panel.
- A plain saved "willing to relocate" never covers a move abroad (`coversAbroad`): such an option is never picked (rules, saved-choice, equivalence), a single US option is preferred, else the user; a question about moving abroad is the user's.
- Screen-out notices (`preamble.ts` `isScreenOut`: an answer gets the application screened out): the rules answer only the label's one question sentence; a notice without its question is the user's (no AI, learned or replayed answer); never equivalence.

## Test round 2 rules

- GPA lists (`saved-choice.ts`): "X or under / below", "Below / Under / Less than X", "X or above / +" and "out of 4.0" are read; a one-decimal value also takes what rounds DOWN to it, never up; a gap between ranges is the user's. "GPA (Graduate / Doctorate)" takes "Not applicable" only when every school entry is readable and none is of that level; "Undergraduate" is the bachelor's entry.
- "Citizenship Status" lists are work-status lists (saved citizen only, private, never AI). An unquoted "If <...> Other, explain" is a follow-up; under a citizenship list a REQUIRED text box gets "N/A", flagged check.
- "Years of experience (excluding internships)": months of jobs whose title is not intern / co-op / trainee / apprentice; none = 0.
- A degree is completed only once its end month is over: a /setup "highest completed" level a dated, running degree contradicts is not used, and the report says when the profile says it finishes.
- A terms box worded as a whole "I agree with the terms and conditions" is the terms permission's. A bare "I Acknowledge" box is the one place help text grants: the whole description read, and every word of it a truthfulness certification (`isPureCertification`).
- A menu's own "Apply Now" is waited for (look and run): its page may come late.

## Live round rules (December 28)

Ten live rounds found these. Each has a test with the made-up candidate and public wordings only.

- **Everyday wordings** (`domain/plain-wordings.ts`): whole wordings ("Work Authorization", "US Citizen?", "Alma mater") said again in the words the rules know. It names a question, never an answer. Add a pattern only for the WHOLE wording; negated, bundled, "ever held", "able to obtain" and other people's stay unmatched. A yes/no list and a status list under the same heading are two questions.
- `leadingQuestion` (`preamble.ts`): a question followed only by harmless statements, under the same guards as `finalQuestion`.
- **What a model picks is a claim** (`domain/choice-claims.ts`), for the AI step and the agent loop, and for a typed "Yes" or "No": an experience, a number of years, a degree or a technology must be in the candidate's data; a "No" the data does not state is refused too; self-ratings, years ranges and legal standings are never the model's. A willingness is kept and flagged "check". A choose-all list loses only what is not backed. Code `UNSUPPORTED_ANSWER`.
- Never asked of a model as well: "do you meet the requirements", how soon they can start, deadlines, a headline, any list naming citizens or U.S. persons. Drafts may not claim vague experience ("several years", "expert") or having used the employer's product, unless the candidate's own words do.
- **One question must not spoil a form**: no in-page selector or id may be built from page text without a length limit (Lever answers as `value`, Ashby questions as `id`). A refused shape logs its place and code only (`shape-error.ts`).
- **Ashby entries can hold several questions** (`unitsOf` in `ashby/enumerate.ts`): a phone box with a texting Yes/No, and the Education History block (school, degree, field, month and year lists). A date box still never gets a guessed day.
- **A sign-in in front of the form is not a filled form**: `preparedCard` says "Not filled yet" however many boxes stood before it.
- Left to the user on purpose: "Are you a U.S. person?" without a definition, whether a clearance was EVER held (only the current one is saved), and a full graduation date when only the month is saved.

### Second live round (December 28, evening)

Ten more real jobs, nothing submitted. Tests: `domain/live-round-3.test.ts`, `workday/actor.test.ts`, `automation/long-lists.test.ts`.

- "Have you worked **with** X before?" is about the employer only when X is the company applied to; "ever worked with / in / on ..." is never the saved "worked here before" answer (`WORKED_ON_RE`, `workedWithSomethingElse`).
- A source option that names another kind of source is no match by its shared words (`otherSource`: "University Job Board" for a saved "Job board"), in every looser matching step.
- A project runs on a platform, and work is production-grade, only where ONE line of the candidate's own says so; a tool in a skills list shows neither (`draft-circumstances.ts`). A picked "I've built ..." sentence is judged the same way (`choice-claims.ts`).
- Native lists are read to 10,000 options everywhere, also right before writing: a school list can hold 3,000.
- Workday prompts: after Enter, the list from before the search is not taken for the answer; a list still open after a miss is closed with Escape (it lay over the degree and field boxes).
- A question put to the candidate ("Are you authorized to work ...") under a work-history heading is not part of the job entry, question mark or not (`generic/refine.ts`).
- Left to the user: the number of internships "completed" while one is running, a self-rating, "who referred you" when nobody did, "have you led a project".

### Third live round (December 28, night)

All twenty runs of the day gone through, nothing submitted. Tests: `domain/run-review-fixes.test.ts`, `workday/actor.test.ts`, `workday/flow.test.ts`.

- A box that takes only a date (`dateBox`) gets today's date, marked to check, once the saved start date has passed; "Immediately" goes only into words.
- Workday schools (`WorkdayActor.pickSchool`): every spelling, the short names (`schoolShortNames`), the telling word, and "Other" only after the server answered that search and nothing listed could be the school (`mayBeSchool` and not `isAnotherSchool`). Marked to check.
- An option list left open is closed by leaving the box, then Escape, then a click on a plain heading, and looked at after each (`closeLists`). The NO_OPTION log has a `trail` of counts per search ("38E:0" = 38 letters typed, Enter pressed, nothing listed), never the words.
- A "which of these technologies" checklist is ticked from the resume (`skills-checklist.ts`), marked to check: a box only when every word of it is backed. How well or how long stays the user's.
- "Were you referred?" is No, and a required "who referred you" is "N/A", only when the saved source is plainly not a person.
- The AI never answers what the user would change or do differently (`isHindsightQuestion`; no `aiBlockReason`, so it can still be typed and reused in the app), and may not claim SQL work (joins, window functions ...) the resume does not show.
- Not a miss: a required cover letter waits for the user's approval unless they let ApplyOS use its letters by itself; a source of "Company website" when the job was queued from the company's own link (marked to check).

## Run reports (review screen)

- A parked row with no report (deleted after 30 days) has an unknown filled count, never "Nothing was filled".

- Fillers call `FillerContext.report(entry)` once per field, next to the `<ats>.field` log; `runAiStep` reports the answers that stuck (`AI_FILLED` / `AI_DRAFT`), so fillers skip those. Any new filler must do the same and build entries with `reportEntry` (`src/domain/fill-report.ts`), which sanitizes: no EEO/demographic or password values, file name only, email/phone masked, AI answers whole. Entries hold personal data: never log them.
- Table `run_reports` (migration 0006), one row per application attempt, written by the worker before each AWAITING_HUMAN and final transition (a failed write never fails the run). `entries` is AES-256-GCM encrypted with the EEO key ring (`src/lib/report-crypto.ts`); without `EEO_ENCRYPTION_KEY` they are stored with no values. `counts` is plain. The maintenance job deletes rows older than 30 days. Read only through `src/db/run-reports.ts` (owner-scoped). Shown on the live page (Review panel) and as counts on `/applications`.

## Learned answers

"Learn from my corrections": what the user types into a field a run left to them is saved and reused (`src/domain/learned-answers.ts` pure, `src/db/learned-answers.ts` owner-scoped, table `learned_answers`, unique per user + normalized label + kind).

- Capture: the read-only rechecks during a human wait (every 2 s) keep the latest value of fields whose report entry was NEEDS_YOU / FAILED; saved when the wait ends by "I'm done, resume" or a resolved page (not on cancel or timeout). The latest answer wins.
- Never stored or reused: EEO, anything `aiBlockReason` blocks (consents, attestations, clearance, compensation, personal and contact details, start dates, GPA, citizenship, ranked and office-attendance choices), signatures, email/tel/file/date/password/lone-checkbox kinds, reference or employer-specific questions, "if yes..." follow-ups, "why / describe" free text, free text over 200 characters.
- Reuse: only when the rules have no usable answer (including a saved value the form does not offer), before the AI step, on an exact normalized label with a compatible kind. Every saved choice must equal a current option (case and punctuation aside), else it is skipped. Report source `past_answer`. Never sent to the AI, never logged.
- UI: "Saved answers from your applications" on `/profile` (edit, delete).

## Questions coming up

Multi-page forms stop once per page, so the user can answer later pages ahead of time.

- Forecast (pure `domain/question-forecast.ts`): from the user's own past run reports for the same host, then (weaker) the same ATS: labels left to the user (NEEDS_YOU, FAILED, or later filled by them) that learned answers, common answers and the profile still cannot answer. Max 12, labels only. Questions `isLearnableQuestion` refuses (EEO, consents, salary, signatures, employer-specific, per-job free text...) are listed as "you'll need to do these yourself" with no input. Reports hold no page numbers or option lists: "later pages" means not on the current run's form, and inputs are text (yes/no questions get a select).
- "Same host" on a shared ATS host (Ashby, Lever, Greenhouse boards) means the same board: first path segment, or `for=` on a Greenhouse embed. The ATS tier keeps only generic questions (nothing naming another company, "why ...", AI/LLM experience, "our / this role / posting") and at most 4.
- Labels shown here and in the top questions are scrubbed of links, emails and phones (`domain/label-safety.ts`); a label that needed it is never learned or grouped. One-time code and CAPTCHA prompts are never forecast, grouped, learned, rule-filled or sent to the model.
- Read: `listPastReports` (`db/run-reports.ts`, owner-scoped, strips values) through `loadForecasts` (`db/question-forecast.ts`). Reports are kept 30 days, so the forecast only knows that far back.
- UI: a panel on the live page (queued, live or prepared) and on `/review` cards, and "Answer upcoming questions" on `/applications` (queued, prepared). `saveUpcomingAnswersAction` takes label and kind from a server-side forecast, never the browser, and saves learned answers. Nothing goes to the AI.
- In a run (agent loop only): `ctx.learned.reload()` reads learned answers again once per page (and after a field handoff) before a required question reaches the user. The field handoff lists what is needed and adds "N more expected on later pages" (`ctx.upcoming`).

## Handoff killer

`domain/handoff-killer.ts` (`topQuestions`) ranks the questions that stopped the most applications in 30 days. It has no screen or push of its own: `loadTopQuestions` only feeds `/profile` and `/setup`; open questions are answered in "One deck of questions".

## Job discovery

- Tables: `job_sources` (shared company lists), `job_postings` (open roles, no description text stored), `job_searches` (one saved search per user, zod-validated jsonb), `job_matches` (user, posting, score, NEW/SAVED/DISMISSED/QUEUED). Migration 0004.
- The worker queue `job-sync` runs `runJobSync` every `JOB_SYNC_INTERVAL_MINUTES` (default 360) and on "Refresh now" (`jobId=job-sync-now`). It reads each due source sequentially with `JOB_SYNC_REQUEST_GAP_MS` between requests, upserts postings, closes postings missing from a COMPLETE list (Workday searches are not complete lists, so they never close there), runs a staleness sweep, then re-matches every user with a saved search. One bad source never stops the run; its short error code is stored, and after 5 failures in a row it is switched off (re-adding it switches it back on).
- Staleness sweep: once per run, after the source loop, `closeStalePostings` closes every open posting not seen for `JOB_POSTING_STALE_DAYS` (default 21). This is what ends filled Workday jobs and the postings of a source that was switched off or stopped syncing, neither of which ever reports a posting gone; the count is logged as `staleClosed`. Keep the window well above the sync interval, or a source that is merely slow would lose its postings.
- A forced run is not "ignore the age": `listDueSources` takes one effective minimum age, and forced runs use `FORCED_SYNC_MIN_AGE_MS` (10 minutes) instead of the scheduled ~90% of the interval. A newly added or never-synced source is still read immediately (re-adding clears `lastSyncedAt`), but pressing "Refresh now" repeatedly does almost nothing instead of re-reading every company list each time.
- `ensureStarterSources` is a one-time seed: it only inserts when `job_sources` is empty, so a sync does not redo ~60 upserts and a starter source someone removed does not come back. Consequence: if a company is added before the first sync ever runs, the starter list is never seeded.
- Fetchers (`src/lib/ats-fetchers.ts`) call fixed hosts only (`boards-api.greenhouse.io`, `api.lever.co` with an EU fallback, `api.ashbyhq.com`, `<tenant>.wd<N>.myworkdayjobs.com`). The only variable is a slug that `src/domain/job-sources.ts` validates first (Workday slug is `tenant/wdN/site`). Redirects are refused, responses are capped (25 MB) and time limited (30 s), every item is validated on its own, and posting links must pass `normalizeJobUrl` (public hosts only). Nothing logs response bodies.
- Matching is rules, no model: title keywords AND a required engineering word, excluded words (senior, levels II/III...), a years-of-experience limit read from the posting text (`extractMinYears`: largest minimum wins, "preferred" mentions ignored; Workday lists have no text so years stay unknown and the UI says so), location tiers (preferred city > preferred state > remote US > other US; non-US dropped when `usOnly`). `PostingForMatch` is pure and unit-tested.
- LinkedIn and Indeed are not fetched: they ban automated access. `/jobs` shows search links built from the saved search; the user pastes a job link under Applications, where a LinkedIn/Indeed link goes through the bridge below.
- Queueing a match goes through `createApplication` and the normal run queue. Nothing is applied to automatically: the form filler still stops at the final review.
- `STARTER_SOURCES` was written from memory and is NOT verified against the live boards; dead slugs show up as failing sources and switch themselves off. The source list is shared by all users (capped at 400); before real users, add per-user source ownership or an admin review of added companies.
- Not built: description-based scoring for Workday (needs a detail request per job), per-user daily limits on adding companies, (new-match alerts: see Real-time job feed).

## Real-time job feed

Goal: apply early. Separate from the 6-hour job sync; shares `job_sources` / `job_postings` / `job_matches`.

The SimplifyJobs new-grad list has its own, faster poll on the same queue: see "SimplifyJobs live feed".

- Queue `job-feed` (`processors/job-feed.ts`, concurrency 1): a poll every `JOB_FEED_INTERVAL_MIN` (default 10, min 5), plus "feed-now" after a company is added, plus weekly discovery. Greenhouse, Lever and Ashby only (`lib/feed-fetch.ts` over the ordinary fetchers).
- Politeness: ETag / If-Modified-Since where the board sends them (304 keeps postings open), at most 2 requests per host at a time with jitter, `FEED_REQUEST_BUDGET` requests per poll (least recently polled first), per-board exponential backoff on errors (missing board: 24 h), a 429 stops that host for the rest of the poll. Poll state is in `job_sources.feed_*`.
- Watchlist (`job_watch_companies`, per user, `/jobs/watchlist`): paste any board or job link (`domain/watch-url.ts`). Seeded once per user from `domain/watchlist-seed.ts` (tokens unverified). Removal is a soft delete so seeding and discovery never bring a company back. Discovery reads the SimplifyJobs new-grad README and only SUGGESTS companies (`FEED_DISCOVERY_ENABLED`).
- Freshness (`domain/freshness.ts`) = earliest reliable of the board's posted time (`posted_at`: Greenhouse first_published, Lever createdAt, Ashby publishedAt), `ats_updated_at`, and `first_seen_at`. `/jobs` opens on "Fresh (last 24h)"; "All matches" hides postings over 30 days unless asked.
- Each poll matches fresh postings from watched boards against the saved search (`matchPosting`: title, excluded words including intern, years, location) and stores `scoreFit` in `job_matches.fit_score`. It reads current state, so it does not matter which sync stored a posting first.
- Alerts at `FEED_ALERT_SCORE` (70): a `notifications` row, unique per (user, posting), so never twice; the bell (root layout) polls `/api/notifications` every 30 s and raises browser notifications. Email is opt-in, one digest per 30 min, title/company/link only, through the SMTP mailer (compose points it at Mailpit, so nothing reaches a real inbox there).
- Auto-queue is opt-in, default off: fit >= `AUTO_QUEUE_SCORE` (80) goes through `queueJobMatches` (daily cap, duplicates, never LinkedIn/Indeed) and ends in `/review`. Nothing is submitted by the feed itself (but see "Automatic submission").

## SimplifyJobs live feed

A role that appears in the SimplifyJobs/New-Grad-Positions README is matched, alerted and (opt-in) queued within minutes.

- Queue `job-feed`, job `simplify` (`processors/simplify-feed.ts`), every `SIMPLIFY_FEED_INTERVAL_MIN` (5, min 3); `SIMPLIFY_FEED_ENABLED` default true. Needs a worker restart to change.
- `lib/simplify-fetch.ts`: one fixed raw.githubusercontent.com URL (`dev` branch, the default), no redirects, 30 s, 8 MB, ETag. 403/429/errors back off (`backoffMs`, longer Retry-After wins). Optional `GITHUB_FEED_TOKEN` only raises the rate limit. Never log the body or token. Feed and startup discovery read the README through the same URL.
- `domain/simplify-feed.ts` (pure): HTML and markdown tables, `↳`, closed rows skipped, only the direct employer/ATS link (never simplify.jobs, LinkedIn, Indeed). 🛂 and 🇺🇸 set `noSponsorship` / `usCitizenOnly`. Lever `/apply`, Ashby `/application` and Workday locale segments are removed from links.
- Storage (`db/simplify-feed.ts`, migration 0021): one `job_sources` row (`ats = 'SIMPLIFY'`, excluded from company-source caps, sync and summaries) with `job_postings.company` per role. A role a company board already has is only tagged (`simplify_listed_at`); one that arrives on a board later takes over the list's copy and its matches. A complete reading closes what left the list; a reading with no rows, or under 30% of what is open, is rejected.
- `matchFreshPostings` includes roles listed in the last 24 h (so the overnight mode does too), whatever their posted date. At the first read, `simplify_listed_at` is the posted date, so old rows do not alert. Alerts, push, digest and auto-queue are `actForUser`, as for watched boards; a role is never alerted twice under two postings.
- UI: `MatchRow.source = "simplify"` shows the "SimplifyJobs" tag on `/jobs`.
- Limits: a Greenhouse role the board publishes under a company-site address is matched by board and job id only; `classifyLocation` reads "Vienna, VA" as outside the US.

## First-hour mode

Opt-in (`user_settings.first_hour_mode`, default off; `first_hour_min_fit` 85, 60-100; `first_hour_max_per_day` 5, 1-20; "First-hour mode" on `/profile` Automation; migration 0024). A strong job is started while it is new.

- Runs inside `actForUser` (job-feed and SimplifyJobs polls), before auto-queue: `processors/first-hour.ts`; pure eligibility in `domain/first-hour.ts`.
- Eligible: a NEW match, fit at or above the threshold, open, never LinkedIn/Indeed, and a freshness within 60 minutes that rests on a board date (`fromAts`). `noSponsorship` is skipped when the user needs sponsorship; `usCitizenOnly` unless `preferences.workAuthorization` plainly says US citizen (unknown = skip).
- Queued through `queueJobMatches` (daily run cap, duplicates) with `fast_lane`; `job_matches.first_hour_queued_at` drives the "First-hour" tag on `/jobs` and `/applications`. Submission rules are unchanged.
- Daily limit: Redis counter per user per UTC day (`lib/first-hour-cap.ts`), failing closed (no Redis = nothing queued).
- Inside the overnight window it is not fast-laned: the application is queued held (`overnight_hold`, no run job), so the overnight scheduler, its limits, parking and the morning stack apply.
- Push at queue time: `firstHourMessage` (company and role only), urgent outside the window; the ready push follows.
- Limits: SimplifyJobs ages are day-granular, so "new" there means new on the list; the list's flags reach a board's own posting only if the list's copy of that role is still stored.

## Closing-soon priority

Queued applications for jobs likely to close soon run first. No migration, no model.

- Estimate (pure `domain/closing-soon.ts`), from the posting copies matching `job_url_normalized`: days open (earliest of `freshnessOf` and `simplify_listed_at`) against the source's median lifetime over closed postings (`closed_at`, capped at `last_seen_at` + 2 days because the staleness sweep closes late, minus `posted_at`/`first_seen_at`; needs 5 samples, else the global median, else 30 days). Urgency 0-100. "Closing soon" = 3 days or less of the usual lifetime left; open more than twice as long as usual = urgency 50 and no tag (evergreen). No known posting = neutral. Closed = no copy open (a SimplifyJobs copy with an open board twin is not closed).
- Order: fast lane stays priority 1; normal runs 2-10 (unknown 6), set in `enqueueApplicationRun` and refreshed every 15 min for waiting/delayed jobs (`processors/closing-soon.ts`, on the maintenance queue). Jobs waiting for capacity sleep and the first to wake claims, so urgent ones recheck a little sooner (`capacityRecheckMs`): a preference, not a strict order. The fast-lane yield is unchanged.
- Closed postings: a run that never started (`started_at` null, `attempt_count` 0, not fast lane) whose posting closed 24 h or more ago becomes FAILED `POSTING_CLOSED` (at the refresh or at claim). A user Retry runs it anyway.
- UI: amber "Closing soon" with the reason as tooltip on `/jobs` rows and QUEUED/prepared `/applications` rows. In the morning stack urgency only breaks ties after fit.

## Fit score, batch queue, review queue

- Fit score: `scoreFit` (`src/domain/job-match.ts`) rates a matched posting 0-100 with up to three reasons, computed when `/jobs` renders (title, required years vs resume months, saved locations, sponsorship, skill overlap). It is separate from `job_matches.score`, which `matchPosting` still writes. Sort and "hide poor fits (<40)" are URL params (`sort`, `hide`).
- Posting text is still not stored: `extractJobSignals` (`src/domain/job-signals.ts`) keeps `{noSponsorship, entryLevel, tech}` in `job_postings.signals` at sync time (null for Workday and until a posting is re-synced).
- Daily run cap: `user_settings.daily_run_cap` (default 25, 1-100) and `run_usage` per UTC day; every user-started run (queue from Jobs, add, retry) goes through `withRunSlot` (`src/db/run-quota.ts`). Worker network retries do not count; cancelling does not refund.
- `/review`: AWAITING_HUMAN (oldest first), running and queued, scoped by user (`src/db/review-queue.ts`), refreshed every 10 s; optional browser notifications while the page is open.

## Batch review mode

`/review/batch` ("Review all (N)" on `/review`): one card at a time over FINAL_REVIEW handoffs and prepared applications, merged oldest first (`mergeBatch`, `src/domain/batch-review.ts`; owner-scoped reads in `src/db/batch-review.ts`, 50 oldest loaded). A card shows ATS, fit score when the feed knows the posting, tailored resume status, the handoff note / gate reasons and the run report panel (never EEO values; never log entries). Actions: open live view, "Open & finish" (the `/review` action), Skip (client only), Discard with confirm (`review/batch/actions.ts`: `discardPrepared`, or `requestRunCancel` for a waiting final review). Nothing is submitted from here, and there is no "I submitted it" (no action supports it). Keys j/k/o/d (`keyCommand`), swipe left/right, bottom bar under `sm`; refreshes every 10 s and keeps the position.

## Run start speed and the warm-pool next step

- Start is timed per attempt: the worker logs one `run.start_timing {applicationId, attempt, createMs, startMs, ipMs, healthMs, cdpMs, totalMs}` line after CDP connects (`src/worker/docker/start-timing.ts`; durations only). Read it before optimizing; `healthMs` (Xvfb + Chromium + guard coming up) normally dominates.
- `waitHealthy` probes at once, then every 250 ms (2 s per probe), and still fails fast when the container died. `RUNNER_HEALTH_TIMEOUT_MS` defaults to 180000 (min 5000). The CDP guard caps its calls to Chromium at 3 s so `/healthz` never hangs.
- Next step (NOT built): a warm pool of pre-started runners, so a run claims an already-healthy container instead of paying `healthMs`. It needs: (1) a per-run CDP/VNC token claim, because today the secret is derived from `(applicationId, attempt)` and baked into the container env at creation, so a pooled container needs a claim step (e.g. the guard accepts a one-time `POST /claim` that swaps in the run's secret and token file, then locks) and a fresh browser profile per claim; (2) container naming and DNS: containers are named `applyos-run-<applicationId>` and the live-view gateway and DB `runnerHost` derive that name, so pooled containers need a neutral name plus a stored address (the worker already prefers the IP) that the gateway reads instead of deriving it; (3) pool sizing against `MAX_RUNNERS`, a max idle age, and reaper rules that distinguish idle-pool from run containers (labels). Never reuse a container across applications.

## Tailored resumes

A resume written for one application, approved by the user before any filler uploads it (one opt-in exception below).

- **Opt-in exception, "Tailor and use automatically"** (`user_settings.tailor_auto_use`, migration 0016, default off, only with tailoring on): a run writes the resume inline when it captures the description and uploads it WITHOUT the user reading it (`tailored_resumes.auto_approved`, APPROVED). The checks catch invented numbers and technologies, not vague claims, and with automatic submission also on an application can go out with a resume nobody has read.
  - Gate (pure `domain/auto-use-gate.ts`, fail closed): blocked by any lint error, any `unsupported_*` (typed text too), dropped number, placeholder or confirmed claim; by filler wording; by a weak opening the source bullet does not have; by a technology its source bullet named and the rewrite lost; by a PDF over one page. `missing_metric`, `missing_tech`, the word count and a weakness the source shares do not block.
  - Repair, no extra model call: a blocked bullet goes back to its source wording (`restored` on the bullet, listed on the card), an unbacked skill keyword is removed, then everything is checked again. Still blocked = not used (`LINT_FINDING` claims, `TOO_LONG`, `STYLE`). The same bullets, order and skills as the profile = `NO_CHANGE`, not used.
  - Automatic submission is not loosened by this: a form carrying an auto-approved resume with any remaining finding, a repaired bullet or skill, or one made from an earlier waiting draft (`needsReading`, `content.readFirst`) gets the gate reason "Read the tailored resume first" (the user's to clear, so it parks; also on reopened runs; unknown = held). The user approving that resume ("I've read it: approve") clears it.
  - Skills-group headings are linted like keywords (`headingClaims`: unbacked technology or unfamiliar name = `unsupported_tech` at "skills"); repair uses the profile's own group name, else "Skills"/"Other".
  - Needs a captured posting, a rendered and stored PDF, and `TAILOR_INLINE_TIMEOUT_MS` (60s) for a new draft. Same model code, caps and sent fields as the queued draft (`writeTailored`).
  - Otherwise the normal resume goes up, any draft stays DRAFT, and `Used your normal resume: <code>` is added to the application's events and card. An existing APPROVED version wins; "Use original" or an edited draft is never overwritten. An existing machine DRAFT nobody touched (row `updated_at = created_at`, so any save by the user disqualifies it) is re-checked against the current profile by the same gate and used (`DRAFT_OUTDATED` when employers, dates, education or source bullets changed). Approval is a compare-and-swap on that, so a simultaneous edit wins. Codes are stored; the card and history show plain words (`fallbackReason`).
  - Fillers must `await ctx.onDescription` before the upload. A description found after the resume field (`profile.resumeReached`), or none at all (bare Greenhouse embed links), means the normal resume.
  - An auto-approved file is reused by later runs of that application (retry, "Open & finish"), even after the setting is switched off; "Use original" stops that.

User's guidelines (in the prompt, `TAILOR_GUIDELINES`, and checked by `src/domain/resume-lint.ts`):
- Every Experience and Projects bullet follows the XYZ / Action-Context-Result formula: "Accomplished [X] as measured by [Y], by doing [Z]".
- The formula is a shape, not wording: never "accomplishing" or "accomplished ... as measured by" (a lint warning, which blocks auto-use; a rewrite using it is discarded).
- Start with a strong action verb (Architected, Built, Automated, Reduced, Migrated, Engineered); never "Worked on", "Responsible for", "Helped with", "Assisted".
- Include the tech stack inside the bullet where it was used.
- Quantify the outcome (latency, test coverage, adoption, time saved).
- Mirror the job description's exact terminology ("CI/CD", "REST APIs") naturally in bullets and the skills list.

Honesty rules (never weaken):
- Employers, titles, dates and education are copied by code from the profile; the model only rewords existing bullets (each names its source bullet) and regroups skills.
- Numbers must come from that bullet or its `impact` fact. No known metric = no number and a "add a metric" flag (never raised when the source bullet has a number); never a placeholder. A rewrite that drops ANY number of its source bullet is replaced by the source wording, and the card says which (`dropped`; `resume-numbers.ts` reads the numbers).
- A technology or posting keyword is used only when the candidate's data lists or clearly implies it (`resume-terms.ts`); otherwise it is shown as a missing keyword.
- **Per bullet**: a bullet may name a technology only if its own source text or `impact` fact shows it, or (projects only) the project's technology list (`bulletBacking`). A job's technology list and the skills list never count. Same rule for lint (ERROR), "Rewrite this bullet", auto-use, keyword placement and the prompt (job technology lists are not sent). The Skills section may draw on all data.
- The user may confirm a flagged number or technology as their own claim ("This is true — keep it" / "Approve anyway"), like typed text: recorded on the draft with the finding and time, shown as "Your claim", never "Verified", and cleared when the bullet changes. Never for placeholders, and never in auto-use.
- "Apply it" (`domain/draft-apply.ts`): every suggestion applies through the same lint as an edit and is refused, with the reason, if it would add a new error; words the user supplies ("What was the number?") are typed text (warnings). One level of undo is kept in `content.undo` and dropped by any other change.
- The employer's own name is never a keyword target.
- Errors (unsupported number/technology, placeholder) block approval. Numbers and terms the user types into a bullet are warnings: they are the user's own claim.
- Limits of the checks: invented claims with no number or technology name ("led a team") are not detected, and unknown technology is only spotted when capitalised. The user's review is the last line.

How it works:
- Tables (migration 0008): `resume_facts` (technologies, impacts, projects; separate from `resume_data` so saving the profile form never drops them), `tailored_resumes` (DRAFT/APPROVED/REJECTED, content, lint, file key), `application_tailoring` (captured posting text, pending/failed code, which resume the last run used), `user_settings.tailor_resume` (default off).
- Queue `resume-tailor` (`processors/resume-tailor.ts`): through the AI session and its daily cap. FAST (Groq) first when the request fits `GROQ_TPM`, with a 2000-character posting if that is what it takes, else WRITE (`domain/tailor-provider.ts`); unusable output is retried on the other one. Posting text from the run, a paste, or Jina Reader (`JOB_POSTING_FETCH`). Text without posting signals (a sign-in wall, an empty shell: `looksLikePosting`) is ignored. A queued draft is written from the role title when there is no posting, and the card says "No job description yet" with a box to paste it; automatic use still requires a posting. Sent: name, roles (up to 6 bullets each, by relevance), the 3 most relevant projects, skills, education, and the posting cut to 4000 useful characters (`relevantPosting`). Each entry carries the posting keywords its own data backs, for the model to aim at. No summary (the template prints none; drafts hold none and the linter ignores old ones). Never email, phone, links, address, GPA or EEO. Never log prompts, replies or content.
- Speed: the queue runs 3 at once; the reader gets 6s (a link that gave nothing is not re-read for 30 min, in memory), a model call gets 18s, a busy or failing provider is skipped instead of slept on (`AskOptions`), and a queued draft ends within 75s. The reply cap is sized to the bullets sent (`tailorMaxTokens`): it counts against Groq's tokens per minute, so a long resume may still not fit Groq's free 6000. Durations are logged as `resume.tailor_timing` / `resume.rewrite_timing`.
- Progress: `application_tailoring.generation` is `<STAGE>:<asked at ms>` (QUEUED, READING, WRITING, CHECKING) or a failure code; a stage unchanged for 2 minutes reads as STALLED (`readGeneration`). The card polls `GET /api/tailored-resumes/status` (owner checked before anything is read).
- Approving while the run is AWAITING_HUMAN sends `SWAP_RESUME`: the worker re-reads the row (same user and application, APPROVED) and calls the handoff's `replaceResume` (`automation/resume-swap.ts`): `setInputFiles` on the run's own resume field through the adapter's guarded actor, no key or other field, and no click except the Greenhouse one below. This is the single, user-triggered exception to "read-only while AWAITING_HUMAN".
- A failed swap that left the normal resume on the form is only a note (report `SKIPPED`), not a needs-you item.
- Greenhouse removes the input after an upload: the swap then clicks the resume group's "Remove file" (see "Form filling" Hard rules), waits for the input, uploads, and confirms the group shows the file name. If there is no such button (or more than one), the input does not come back, or the upload cannot be confirmed, nothing else is tried ("Attach" and "Enter manually" are never clicked): event + report entry "Couldn't swap the resume automatically — upload <file> yourself". `application_tailoring.resume_used` holds SWAPPING / SWAPPED / SWAP_WAITING / SWAP_FAILED for the card. The profile's default resume never changes.
- A run captures the description (`FillerContext.onDescription`, every filler must call it) and queues a draft; it never waits for it. `processors/application-run.ts` uploads the APPROVED PDF if there is one, else the original, and records which.
- Profile section "Facts for tailored resumes": "Suggest from my bullets" (`domain/resume-suggest.ts`) offers technologies the bullets name; nothing is saved until the user adds them and saves.
- Card (`components/resume/tailored-card.tsx`): one phase (`tailorPhase`: not started, writing, failed, ready, approved, on the form, using original, submitted), one state sentence (`stateLine`) and one primary action. Actions follow the application: waiting = swap; prepared = "Reopen with tailored resume"; other failures = "Retry with tailored resume" (same daily cap and "I checked" rule as Retry). `runWithTailoredAction` approves the draft first if needed (preview required, lint errors block), then uses `resumePrepared` or `retryApplication`.
- Verified view (`domain/claim-verification.ts`, built into `draftView`): each bullet lists what backs each number and technology (the linter's rules, against the current profile) with a "Verified" / "Your wording" / "Needs a fix" / "Needs a look" chip, and the card says "Every claim verified" only when nothing is unbacked. It is display only (approval still turns on lint errors); names outside the vocabulary and profile lists, and vague claims, are not checked.
- Review: original beside tailored with changed words marked, "Unchanged" labelled. Inline edits autosave (800 ms), which re-lints, re-renders and makes the version a DRAFT again. Approve carries the version on screen and is refused if the draft changed since.
- "Rewrite this bullet" (`domain/bullet-rewrite.ts`): a `rewrite-bullet` job makes one FAST call; a reply with an unsupported number or technology, a placeholder, or without the source's numbers is discarded. A passing one is only a suggestion (Redis, 15 min) until the owner accepts it. 40 per user per hour.
- Keywords (`domain/keyword-panel.ts`): used, supported but unused, missing (never inserted). A keyword goes into a bullet only when that job or project's own data shows it; otherwise it can only be added to Skills.
- PDF only (`src/lib/resume-pdf.ts`, pdf-lib, WinAnsi Times), stored like other resumes. The layout follows the user's Overleaf "SWE Resume Template": Education, Experience, Projects, Technical Skills; no summary section; no location anywhere; one page at 10pt (9.5pt if that avoids a second page). UI: card on `/applications/<id>/live` and a section on `/profile`.
- Preview: `GET /api/tailored-resumes/<id>/preview` (owner-scoped, inline, `no-store`) renders a draft from what is saved, stores nothing, and returns the stored file once APPROVED. The card shows it inline and reloads it after each save. Approve stays disabled until the preview showed the saved version, while edits are unsaved and while there are errors, and says which (`domain/approve-gate.ts`, client side; the server checks errors and the version again).

## Self-healing ops

The `ops` compose service (`src/ops`, profile `runtime`) fixes the stack so nobody has to run docker commands. No HTTP port; the web app talks to it over Redis (`src/lib/ops-protocol.ts`). Import rules: `src/ops` may import `db`, `lib`, `queue` and `src/worker`; `src/app` must not import `src/ops` or `src/worker`.

- Healthchecks: every long-running service has one. Worker and ops touch a heartbeat file; the worker also writes `applyos:worker:heartbeat` (time, build, which AI keys are set).
- Autoheal (every 30 s): a service of THIS compose project that is `unhealthy` twice in a row is restarted, at most 3 times per 15 min, then left alone ("degraded") until healthy or fixed by hand. Runner containers are never touched (only the reaper does).
- Fix loop (every 60 s): egress proxy unhealthy (its check is a real CONNECT to the job site) while the internet works -> restart once per 10 min; worker heartbeat older than 90 s twice -> restart; runner image missing -> alert only (`pnpm runner:build`); RUNNING with no heartbeat or container for 5 min -> `recoverStuckRuns`. Actions go to `ops_events` (30 days) and `ops.*` log lines.
- `/system`: status lights, recent events, "Run checks now", "Fix" buttons (fixed list `OPS_FIX_ACTIONS`), auto-update switch. Admins only: `OPS_ADMIN_EMAILS`, else the first account (`src/lib/ops-access.ts`).
- "Copy details for support" (diagnostics) in the live page's overflow menu: owner-scoped status, history, report labels/outcomes and this application's worker log lines, built by `src/lib/diagnostics-bundle.ts` (field allowlist, sensitive lines dropped, 40 KB). Never add values to it.
- Hot reload: `src/ops/supervisor.ts` restarts worker, gateway and ops (SIGTERM first) 3 s after `src/` or `.build-id` stops changing; `.reload-hold` pauses it. The worker gets `DRAIN_MAX_MS` + 10 s to exit (it drains, see below) before SIGKILL; gateway and ops 15 s. `scripts/apply-patch.sh` recreates containers only for compose/dependency/supervisor changes.
- Drain ("Updates never kill runs"; `worker/drain.ts`, decisions in pure `domain/drain-plan.ts`): on SIGTERM, or a request from ops over Redis (`lib/worker-drain.ts`, `worker/drain-watch.ts`), the worker stops claiming runs. Waiting runs are parked as prepared at once ("Paused for an update. Open it when you're ready"). Running ones get `DRAIN_RUNNING_GRACE_MS` (120 s) to reach a handoff (parked immediately; no automatic submission is started while draining) or finish; then one is queued again once (event metadata `WORKER_RESTART_REQUEUED`, payload `restartRequeued`) if it never involved the user or their answers can be replayed, otherwise parked. Submit pressed or on record: never parked or queued; `SUBMIT_UNKNOWN` rules apply. Bounded by `DRAIN_MAX_MS` (180 s). Logs `worker.drain` (counts only), records "Paused N waiting applications for the update" in `ops_events`, and sends each affected user one non-urgent push. A Docker stop or restart is only safe with a long enough timeout: the worker's `stop_grace_period` is 200 s; autoheal restarts (unhealthy worker) still use 20 s, and the Fix button drains first.
- Auto-update (`src/ops/updater.ts`, every `AUTO_UPDATE_INTERVAL_MIN`): only when the checkout is on `claude/updates`, clean, and the update is a fast-forward; pauses the run queue and has the worker drain before touching files (no waiting for runs to end; an unanswered request is logged and the update goes on); installs and migrates as needed; rolls back the pulled commits if a healthy stack is unhealthy 2 min later (migrations stay). It cannot recreate containers or build images: that is recorded as "needs manual restart". Never pushes, never touches another branch.

Security:
- `ops-docker-proxy` (`CONTAINERS=1 IMAGES=1 POST=0 ALLOW_RESTARTS=1 ALLOW_LOGS=1`, so container logs are readable) is separate from the worker's proxy so ops cannot create, start or exec. It CAN read every container's environment and logs, and restart/stop/kill any container on the host. `src/ops/docker.test.ts` pins the calls.
- Auto-update means: whoever can push to `claude/updates` can run code on this computer (the pulled worker code drives Docker with create rights). Protect the branch, keep `GIT_UPDATE_TOKEN` read-only, and switch it off (`/system` or `AUTO_UPDATE_ENABLED=false`) where that is not acceptable.

## Phone app (PWA + Web Push)

Home Screen app for iPhone (iOS 16.4+) with push notifications.

- PWA: `src/app/manifest.ts` (standalone, starts at `/review`), icons in `public/icons` (source `mark.svg`), Apple meta and `viewport-fit=cover` in the root layout. `public/sw.js` handles only `push` and `notificationclick` (same-origin paths). It has no fetch handler: never cache pages or API responses.
- Config: optional `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` (`src/lib/push-env.ts`; `pnpm push:keys`). Missing or malformed = push off, nothing else changes. The web app reads them from `.env`, the worker from compose.
- Data: `push_subscriptions` (owner-scoped, `src/db/push-subscriptions.ts`, at most 10 per user), `user_settings.push_enabled` (default true, set on subscribing). Endpoints must be https on a known push service (`domain/push-subscription.ts`, SSRF guard, checked on save and again on send). Never log endpoints or keys.
- Sending: `createPushSender` (`src/lib/push.ts`), used by worker and web; never throws; deletes on 404/410. The run processor never awaits it.
- Payloads come only from `domain/push-messages.ts`: company, role or posting title, counts, a relative path. Add new notifications there, never with field values or other personal data.
- When: handoff to the user ("<Company> needs you"), confirmed automatic submission, prepared park (count), new job-feed alerts (one per poll), and the test button. The reaper's and startup recovery's transitions do not notify.
- Phone UI: `tap` utility and coarse-pointer rules in `globals.css`; the live page's actions are a fixed bottom bar below `sm`; the typing bar types into the noVNC view (the gateway filter still decides; see "Live viewer on a phone").
- HTTPS is required: `scripts/server/configure-env.sh` runs `tailscale serve` (:443 -> web, :8443 -> gateway) and sets the https/wss URLs; without tailnet certificates it stays on http.

## Self-improving ApplyOS

Off by default. Each night the ops service turns the last 24 h of failures and handoffs into one GitHub issue; `.github/workflows/claude-fix.yml` turns that into a PR against `claude/updates`. Only the owner merges (owner setup: `docs/self-improving.md`).

- Digest (`src/lib/improvement-digest.ts`, pure): grouped by site (ATS + host) and type (NO_OPTION, NOT_STUCK, FORM_NOT_FOUND, APPLY_TIMEOUT, LOGIN_REQUIRED, AI_ERROR, FIELD_FAILED, RECURRING_HANDOFF at 2+), plus failure codes and report counts; at most 40 KB. It reads allowlisted worker log events (`DIGEST_EVENTS`) and allowlisted fields only; `ops/improvement-queries.ts` selects hosts, codes and counts. Never report entries, values, EEO questions, or option texts of personal questions; users' names and emails and every email/phone/URL query/token are redacted. A new field-level log event must be added to `DIGEST_EVENTS` to show up. Labels are untrusted page text: keep the markup stripping.
- Failure snapshots (`domain/failure-snapshot.ts`, `worker/automation/failure-snapshot.ts`, table `failure_snapshots`, migration 0029; `FAILURE_SNAPSHOTS`, default true): when a field ends `DEGRADED:*` / `NEEDS_HUMAN_MAPPER`, one read-only `evaluate` keeps its DOM structure (tags, roles, types, aria, automation ids, classes, label and option texts), never values, hidden inputs, typed or chosen text, or anything holding what we know about the candidate. EEO, secret and legal-status fields are skipped. 8 KB per field, 20 per run, 30-day retention. The digest includes up to 10 (without owners) inside the 40 KB cap; `pnpm dev:snapshot-fixture <id>` prints one as fixture HTML. New fillers call `ctx.snapshot` next to their `<ats>.field` log. Text scrubbing is pattern-based: a name the profile does not hold would get through.
- Job (`src/ops/improve.ts`): `IMPROVE_DIGEST_ENABLED`, sent at `IMPROVE_DIGEST_HOUR`:30 in the ops container's `TZ`, one issue per day (labels `applyos-digest`, `claude-fix`), 3 attempts. `GITHUB_ISSUES_TOKEN` is Issues-only; never `GIT_UPDATE_TOKEN`. `src/lib/github.ts` calls api.github.com only, no redirects; never log the token or body.
- Workflow: the agent's job has a read-only token and hands over a patch; a separate job runs typecheck/lint/tests without secrets; a third, running no repo code, applies `scripts/ci/check-fix-patch.sh` (only `src/` and `docs/`; safety-critical paths refused), pushes a branch, sets the `nightly-fix/checks` status and opens the PR. Never merge automatically, and never give the agent's job a write token. Add new safety-critical files to the guard's list.

## Real-form test library

Sanitized copies of real BLANK job forms, replayed in tests so a site that was fixed stays fixed. Migration 0034 (`form_copies`).

- **Capture** (`worker/xray/form-copy.ts`, `FORM_LIBRARY` default true): after a look-only visit has read a form (`complete` / `first_page`, no code, some questions), one more read-only `evaluate` (`form-copy-page.ts`, in look-page's allowlist) copies the page. No click, key or navigation, and a failure never changes the look. Never a password page, visible CAPTCHA challenge, sign-in, block or privacy page, LinkedIn/Indeed/Wellfound/Work at a Startup.
- **Never weaken** (pure `domain/form-copy.ts` decides what is kept): no values, checked or selected state, text boxes' content, scripts, handlers, styles, images, comments, link / frame / form addresses or data-attribute URLs; candidate details, emails and phones scrubbed as failure snapshots do; prose trimmed; over 400 KB = not kept. Kept: tags, ids, classes, ARIA, data hooks, question and option wording, open shadow roots (declarative), and computed display / visibility / opacity / position with rects for controls and what covers them. Never log the page.
- One per (user, site family, form signature), newest 8 per ATS (24 for "other"), 90 days (maintenance).
- **Export**: /system "Download saved form copies (N)" (`/api/system/form-copies`: session + ops admin, own rows only): zip of pages plus `manifest.json` (ats, host, date, fields as the scan saw them).
- **Import**: `pnpm dev:import-forms <zip>` writes `worker/automation/real-forms/<ats>/<name>/{form.html,expected.json}`, refusing scripts, values, addresses, emails and phones. Read the page before committing it: the checks are patterns, and a name the profile does not hold would get through.
- **Replay** (`real-forms.browser.test.ts`, needs Chrome, network cut): the real look reader, then the real filler with a made-up candidate. Always fails on: a press on Submit, "ready" with an empty required field, an answer listed in `expected.wrong`. With `"reviewed": true` also: a field not read with its label / kind / required, or a required field neither filled nor left to the user. A new import is `reviewed: false`: check it, then set true.
- Limits: a copy has no site scripts, so custom dropdowns cannot open (`readOnly`: reading only is checked), and nothing that depends on the site reacting is tested (suggestions, uploads being parsed, Next pages, errors). Only the page's first screen. Layout is approximate (pseudo-element covers are lost). Greenhouse boards read from the published questions are never visited, so never copied.
- `imitation-*` forms are rebuilt from our own pages (`pnpm dev:seed-forms`); they are not real sites.

## Practice forms (the filler's score)

The questions of 36 real public postings (11 Greenhouse, 13 Lever, 12 Ashby), filled by the real fillers after every change. **Run `pnpm score:forms` before and after a filler change.** `practice-forms.test.ts` fails on any wrong answer, any required miss, a form that does not finish, or a site asking the user on more forms than before; never raise its numbers or edit a form to make it pass.

- `worker/automation/practice-forms/`: `greenhouse.ts` / `lever.ts` / `ashby.ts` (wording, options and what is required, typed in from the page), `candidate.ts` (made up, every saved answer given, a fixed day), `pages.ts` (puts a form on this repo's fake pages), `score.ts`.
- Every question says what is right (`want`) or whose it is (`yours`: "essay" = the AI may draft it, "fact" = only the user knows; `ok` = also fine). Decide that BEFORE running the filler on a new form. Forms hold public wording only: no emails, phones, links, or anyone's answers.
- The stand-in AI drafts essays and says "don't know" to everything else, so no score depends on a model.
- **What it does not prove**: the markup, uploads being parsed, live suggestions and menus are the fakes'. Options marked `assumed` were not read, and `paraphrased` forms have some wording rebuilt. A form's score says little about a form nobody has read: on 12 forms read after the first fixes, 7 finished before those fixes and the same 7 after. To measure a change honestly, score new forms before fixing anything on them.
- Workday has none: its forms sit behind an account.

Rules it led to (what they must not answer is in `domain/practice-form-rules.test.ts`):
- `domain/checkbox-groups.ts` is the one mapper for tick-box groups in all four fillers: languages, ranked preferences, pronouns, source, work arrangement, and questions that take one answer.
- A job outside the US (`jobOutsideUS`): saved work authorization, sponsorship and relocation answers are not used unless the question names the United States.
- "I understand this is an in-person role in X" is confirmed only with `autoAcknowledge`, `onsite_ok`, and living there or willing to move; never when it says anything more.
- "Within commuting distance of X" is only ever answered "No", for a state neither the user's nor next to it. `ruleChoice` leaves alone what `mapField` left to the user on purpose.
- A Yes / No is never typed into a question asking what, which, when or how.

## LinkedIn/Indeed bridge

A LinkedIn, lnkd.in or Indeed link on the queue form (or shared to `/share`) is never fetched, opened, stored or sent by the form to the server. The user gives company and title (prefilled from the link's words or share text) and ApplyOS finds the job on the company's own board. `isBlockedSite` includes lnkd.in.

- Pure logic in `domain/job-bridge.ts` (link/share parsing, company keys, at most 3 board tokens, title and location matching). Seniority and level words must agree (no level = level I); new grad, early career, university grad and entry level are one term.
- `lib/job-bridge-resolver.ts`: stored postings first (`db/job-bridge.ts`, shared lists only), else at most 9 board probes (known boards, then token guesses on Greenhouse, Lever, Ashby) through the ordinary fetchers, so their host, size, time and redirect limits apply (Lever's EU fallback can add a request). Workday is only matched from stored postings.
- Actions in `app/applications/bridge-actions.ts`. Queue is the ordinary `addApplicationAction` (`createApplication` + `withRunSlot`); "Watch <company>" uses the user's watchlist.
- Share: manifest `share_target` -> `GET /share`, which only fills the form. iOS does not implement Web Share Target, so this works on Android/desktop Chrome only; on iPhone, paste the link, or use a Shortcut that opens `/share?url=<link>`.

## Warm-intro engine

Who the user knows at each company, and a referral ask they send themselves. LinkedIn is never fetched or automated, and nothing here is ever sent by the app.

- `/network`: upload LinkedIn's own `Connections.csv` export (5 MB, 20k rows; `domain/connections-csv.ts` skips the Notes preamble and unreadable rows), add/edit/delete, "delete all".
- Tables (migration 0015): `contacts` (unique per user + profile URL; only `https://www.linkedin.com/in/...` is kept) and `referral_asks`. Referral asks are NOT `outreach_drafts`: that table feeds the approval-and-send worker and needs a recipient; these have no send path and their own statuses (DRAFT, SENT_BY_USER, REPLIED, REFERRED, set by the user). Re-import updates by profile URL and keeps relationship, UNCW flag and notes.
- Matching is pure (`domain/company-match.ts`): `companyKey` (suffixes, punctuation, a small alias table) and ranking by closeness, title relevance, then recency. `contacts.company_key` is stored: changing `companyKey` needs a backfill.
- UI: "You know N people at X" on `/applications` and `/jobs`; the top-5 panel on the live page and `/network?company=`.
- Drafting: the action saves an offline template at once, then queues `referral-draft` (20 per user per hour); the worker replaces it only while it is an untouched DRAFT, using the WRITE provider under the AI caps. No provider = the template stays. Sent about the contact: first name, title, company. Never their email, URL, notes or relationship; candidate facts are the AI step's without links or saved answers. Output is validated (LinkedIn <= 300 chars, email <= 120 words, no placeholders, links or contact details).
- Contacts are other people's personal data: owner-scope every query and never log names, companies, emails or message text.


## Recruiter magnet profile

A portfolio page and GitHub profile README built on demand from the default profile and `resume_facts`, so they are always current. Nothing is published or pushed; `docs/portfolio.md` tells the user how.

- Pure `src/domain/portfolio.ts`: `buildPortfolio` is an allowlist (never phone, location, preferences or EEO; email and GPA only on opt-in, carried as query params and not stored; the README never has the email). Free text holding contact details or a street address is dropped, as are summary sentences naming the home city. Links are http(s) only. All user text is HTML- and Markdown-escaped; the export has no scripts and a `default-src 'none'` CSP. It also returns a gap checklist (owner only).
- UI: "Portfolio" on `/profile`, private preview at `/portfolio`, downloads at `/portfolio/download`. All call `verifySession()`; there is no public route.
- "Polish with AI" is opt-in: job `portfolio-polish` on the `resume-tailor` queue (WRITE provider, daily AI cap, 10 per hour). Only the About changes, and `domain/portfolio-polish.ts` rejects unsupported numbers or technologies with the tailored-resume linter. The result lives in Redis (90 days), is bound to a hash of the resume data and re-checked before display. No table.

## Backups

Nightly backup of the always-on server (`docs/azure-hosting.md`, "Backups").

- `scripts/server/backup.sh` (root): `pg_dump -Fc` through `docker exec` (container found by compose labels, no compose file read) and a tar.gz of `.data/uploads` into `/var/backups/applyos/<UTC stamp>/` (700/600) with `manifest` and `SHA256SUMS`. Keeps the newest of the last 7 days and of the last 4 Sundays. Never includes `.env`; the user keeps their own copy (above all `EEO_ENCRYPTION_KEY`).
- `install-backup.sh` (called by `setup-server.sh`) installs a ROOT-OWNED copy at `/usr/local/sbin/applyos-backup`, `/etc/applyos-backup.conf` and `applyos-backup.timer` (04:15, Persistent, idle priority, flock). Never make the unit run the checkout's script: the checkout auto-updates. Changes to `backup.sh` need `install-backup.sh` again.
- `restore-backup.sh <dir>` (ubuntu user): checksums, typed `yes`, pre-restore copy, drop/create + restore + migrate, replace uploads, restart. It turns automatic submission off, because the `submissions` double-submit guard went back in time too.
- Off the server: the latest backup is also in `/home/ubuntu/applyos-backup-latest/` (600) for `pull-backup.sh` on the Mac (bash 3.2 compatible; keeps 7). Optional `RCLONE_REMOTE` in the conf, off by default; never store its credentials in the repo.
- `/var/backups/applyos/last-status.json` (no secrets) is read by `pnpm doctor` (`src/ops/backup-status.ts`), which warns after 36 h. Nothing on `/system` yet (ops has no mount of that directory).

## Startup discovery

Finds startups on a public list and gets their open roles into the ordinary job pipeline. Nothing new is applied to or submitted.

**Sources (checked 2026-12-23; re-check the terms before adding one)**

| Source | Decision |
|---|---|
| yc-oss company list (`yc-oss.github.io/api/companies/hiring.json`) | **Used.** Public static JSON published for programmatic reading, no login. Caveats: unofficial, built daily from the search index behind YC's site (YC's own terms forbid scraping that site), and no LICENSE file was found in the repo. If YC or the project objects, set `STARTUP_DISCOVERY_ENABLED=false`. |
| SimplifyJobs New-Grad-Positions README (already used by feed discovery) | **Used as a hint only**: which job board to try first for a YC company. It is not a startup list, so it never tags anyone. |
| ycombinator.com company and job pages | **Not used.** Terms of Use forbid robots and scraping; robots.txt also disallows `/companies`. |
| Work at a Startup | **Never.** Needs a login. |
| Getro portfolio boards | **Not used.** Terms 7.2.8 forbid crawling and scraping. |
| Consider portfolio boards (a16z, Sequoia and others) | **Not used.** Terms 1.4 forbid automated access without written permission. |
| Wellfound, LinkedIn, Indeed | **Never automated.** |

**How it works**
- Job `startup-discovery` on the `job-sync` queue (`processors/startup-discovery.ts`): daily, plus on demand with `enqueueStartupDiscoveryNow(getJobSyncQueue())`. The list is re-read at most weekly (every time on demand); a failed or empty download keeps the stored list. Env: `STARTUP_DISCOVERY_ENABLED` (**false by default**: nothing reads the unofficial yc-oss list, on a schedule or on demand, until set to true), `STARTUP_REQUEST_BUDGET` (800 per run). Off when `JOB_SYNC_ENABLED` is off.
- `domain/startups.ts` keeps `status = Active` and `isHiring` companies (zod per row). `startup_companies` (migration 0017) holds the public metadata and resolution state.
- Resolution order: North Carolina, then US/remote, then the rest. At most 2 tokens (website name, company name, list slug) on Greenhouse, Lever and Ashby, sharing `boardRounds` with the bridge and `pollBoard` with the feed; at most 2 companies in flight, with jitter. A board already in `job_sources` under the same name is linked without a request. A board needs at least one posting; a guessed Greenhouse board must also carry the company's name. **Lever and Ashby boards publish no company name, so a namesake's board can be matched by mistake.**
- Misses retry after 30 days, errors after 1, 2, 4... days (max 30). A 429 drops that host for the run and the affected companies keep their turn. Unfinished companies carry over to the next run; a full first pass takes a couple of weeks.
- Cap: sources created here have `job_sources.startup = true` and count against `MAX_STARTUP_SOURCES` (600), not the 400 of `MAX_JOB_SOURCES`. Every one is read by the normal job sync, which then takes several runs to cover everything.
- Matching is the ordinary `matchPosting` / `scoreFit` against each user's saved search. Then startups with an open match become watchlist suggestions, or are watched outright if `user_settings.auto_watch_startups` (default off). Removed companies stay removed. Only watched boards get the real-time feed and alerts.

**Read API for the UI** (every per-user call takes `userId` from `verifySession()`)
- `listJobMatches(db, userId, statuses, limit, { startupOnly: true, ... })` (`db/jobs.ts`) is the "Startups" filter. Every `MatchRow` has `startup: { source, batch, stage, teamSize, industries, websiteHost } | null`.
- `startupTag(row.startup)` (`domain/startups.ts`, client safe) gives "Startup · W24".
- `getAutoWatchStartups` / `setAutoWatchStartups(db, userId, on)` (`db/startups.ts`) for the opt-in toggle. Suggestions appear through `listWatchCompanies` (`suggested: true`).

## UI design system

Redesign done. Stage 1: tokens, fonts, theme, shared components, shell, `/review`, `/applications`, loading / error / not-found. Stage 2: the live page (one layout per state), the ready page, app icons. Stage 3: Profile, Jobs and every other page.

- **Tokens** are CSS variables in `src/app/globals.css`, each with a light and a dark value, exposed as Tailwind colours. Use tokens, not raw colours. Surfaces: `bg-page`, `bg-card`, `bg-inset`; hairline `border-line`, stronger `border-line-strong`; text `text-ink`, `text-muted`, `text-faint`. The two dark blocks (system and chosen) must stay identical (`domain/theme.test.ts`).
- **Status colour, one meaning each:** indigo = primary action, link, submitted (`bg-primary`, `text-link`, `bg-indigo-badge`); emerald = running (`success`); amber = needs you (`warn`); cyan = verified (`info`); rose = blocked, failed, destructive (`danger`); gray = queued, prepared, information tags (`neutral-badge`). `teal-badge`, `soft`, `track`, `bright` are old names that point at these. The button fill is `#4f46e5` in both themes (white on `#6366f1` is under 4.5:1). Documents (resume previews) stay on white paper.
- **Theme:** follows `prefers-color-scheme` unless the `theme` cookie says `light` or `dark` (System / Light / Dark: shell More menu and Profile > Automation > Privacy). Never stored in the database. A script in `<head>` reads the cookie before first paint and sets `data-theme` (`domain/theme.ts`); `cookies()` in the root layout would block every page under Cache Components. The `dark:` variant follows the same choice.
- **Type and shape:** Geist and Geist Mono via `next/font/google`; mono with tabular numerals for counts, scores, times. Sizes 12 / 13 / 14 / 16 / 22, radius 6 / 8 / 10, 8px spacing, targets at least 44px. No cards inside cards: separate with hairlines or a surface shift. One filled button per view; destructive is rose text.
- **Components** in `src/components/ui/`: `Button`/`buttonClass`, `Card`/`cardClass`, `fieldClass`, `Badge` (`badgeVariantFor`), `PageHeader`, `Tabs`/`TabSection` (`?tab=`), `LinkTabs`, `RowMenu` (a row's other actions), `Switch` (a native checkbox with `role="switch"`), `StatCard`, `ProgressBar`, `FitRing`, `EmptyState`, `pageClass`/`pillClass`.
- **Why it stopped** is worded in one place: `domain/stop-reason.ts` (`stopReason`, `stopAction`, `statusLine`). Internal codes and env variable names never reach a page.
- A parked application with nothing filled says why (`emptyParkReason`: couldn't read the form, couldn't finish the first page, needs an account / sign-in, CAPTCHA), never "ready to finish". Beside a Workday account card, "Open & finish" is secondary.
- `/review`: "N need you" = waiting right now (the same number as the nav badge; prepared is counted beside it). One "Review N filled forms" (final reviews plus prepared, so it can differ from the headline), one question-deck banner ("N questions would finish M jobs"), the Needs-you list, then Prepared (grouped by ending) / Running / Queued folded away.
- `/applications`: paste bar (company and role appear once there is a link), chips Needs you / In progress / Done (`groupOf`; `?status=` also takes one stage), a status line, at most two tags, one action and a `RowMenu` per row.
- Tabs keep every section mounted and hide the rest: the profile form spans Basics, Experience and Answers and replaces the whole profile on save, so never render only the active tab's fields.
- `/profile`: Basics / Experience (also the old `?tab=resume|projects`) / Answers / Automation, with "not set" counts (`components/profile/answer-fields.ts`, the common questions only). Answers is grouped, unset first. The profile form keeps one save bar, shown only when something changed; settings with their own action save as they are flipped (`components/ui/settings-form.ts`: `submitKeeping`, `saveOnChange`, which asks before automatic submission, automatic resume use and auto-queue are turned on).
- Page pattern (all other pages): short intro, one filled button, lists as one bordered box with hairline rows, one row action plus `RowMenu`, details folded in `FeatureCard` / `<details>`. No env names, paths or codes on screen (`/system` keeps them under "Technical details"; its rows and verdict are `domain/system-view.ts`).
- What cannot be undone asks first (`ConfirmButton`, or `window.confirm`), in the `danger` style.
- Text inputs, selects and textareas use the `field` border (`--field-line`, 3:1).
- Shell (`src/components/shell/`): sidebar from `md` (Review, Applications, Jobs, Profile, More; Network is under More); on phones a top bar plus five-item tab bar (Review, Applications, Jobs, Profile, More; More opens a sheet holding Network and the rest), which is dropped under `sm` on pages with their own bottom bar (`hasOwnBottomBar`; the top bar then carries More). The root layout renders it, so its server slots use `getSession()` and render nothing signed out (never `verifySession()`, which would redirect the login page).
- Chart series use `bg-chart-started` / `bg-chart-submitted` (checked with a colour-blindness validator, light and dark).
- Live page (`components/live/live-viewer.tsx` renders header, state card and views; the page passes server slots): header is company · role, status pill, ATS and field count in mono, one overflow `RowMenu` (Cancel run, "Copy details for support"). Waiting: an amber-bordered task card with the reason, inline fixes (`ReviewPanel only="needs"`; the rest of the report is "What was filled" below, open for AI or "Check this" answers) and one lead button (`leadAction`, `lib/live-controls.ts`: Review & submit / Take control / I'm done, resume). Prepared: "Open & finish" card. Failed: one error card with Retry (the existing action; the "I checked" box for `SUBMIT_UNKNOWN`). The browser is shown only while RUNNING or waiting, with the timeline beside it from `lg`. On phones the card's buttons are a fixed bottom bar.
- `/applications/<id>/ready`: facts and fit reasons left; AI and "Check this" answers open, the rest folded, changed resume bullets right; one action bar (`ActionBar`: Not now, Edit answers, Submit). It is in `hasOwnBottomBar`.
- Tailored resume, cover letter and research cards start collapsed; a draft shows only changed or flagged bullets until asked.
- Live page views (`?tab=browser|theater`, "Theater" is labelled Highlights) stay mounted so switching keeps the noVNC connection. Steps come from the server render plus `GET /api/applications/[id]/steps` (SSE): owner-scoped read BEFORE subscribing, each message zod-validated (`lib/run-step-stream.ts`), closed on disconnect and after 15 min. Field bursts are staggered (`scheduleReveal`, none with reduced motion).
- `/insights` (under More): "time saved" is always labelled Estimate with its editable assumptions; company names are in the shareable summary only with `?companies=1` (the tick box).

## Run timeline and analytics

Backend only; the screens are redesign stage 2. No values are ever stored or published here.

**Timeline**
- Table `run_steps` (migration 0018): per application attempt, `seq`, `at`, `kind` (OPENED, PAGE, FIELD_FILLED, AI_ANSWERED, RESUME_UPLOADED, WAITING_FOR_YOU, RESUMED, SUBMITTED, PARKED, FAILED), sanitized `label`, `counts` `{filled, ai, needsYou, total, you?}`, `acted`, `snapshot_key`. At most 300 per attempt, kept 365 days.
- `worker/processors/run-recorder.ts`: batched, fire and forget, never fails a run. Fields come from the worker's wrapper around `FillerContext.report` (label, kind, outcome, source only), so fillers need no extra call. Adapters report a page's fields when they finish it, so field steps arrive in a burst: an animation should stagger them itself. Labels drop links, emails, phone numbers, the user's name and self-ID wording (`sanitizeStepLabel`).
- A run ended by the reaper or startup recovery has no closing step: use the application's status.
- Live: each step is published at once on `runStepsChannel(applicationId)` = `applyos:run:<id>:steps` as `RunStepEvent` (`runStepEventSchema`, `domain/run-timeline.ts`): `{v:1, applicationId, attempt, seq, at, kind, label?, counts?}`. The channel has no access control: a route must check ownership (`getRunTimeline` not null) before subscribing, then merge by `attempt` + `seq`.
- Read: `getRunTimeline(db, userId, applicationId, attempt?)` (`db/run-timeline.ts`).
- Screenshots: `RUN_SNAPSHOTS` (default false; needs a restart of the worker). At most 4 per attempt (the form at handoff, the confirmation), JPEG, `runs/<userId>/<applicationId>/<attempt>-<n>.jpg`. **They show the filled form, so they are personal data: never log them.** Served only by the signed, owner-checked `/api/files` route (sign `snapshotKey` server side); files deleted after 30 days.

**Analytics**
- Pure `domain/analytics.ts`; owner-scoped `db/analytics.ts`: `getAnalytics(db, userId, {from?, to?})`, `getShareableSummary(db, userId, {from?, to?, includeCompanies?})` (aggregates only; companies only when asked for that export), `getTimeAssumptions` / `saveTimeAssumptions`.
- Replies, interviews, offers and rejections (`outcomes`) come only from `application_outcomes`, what the user records ("Fast-loop targeting"); email is not read. `referrals` comes from the statuses set on referral asks. The shareable summary does not include outcomes.
- "Time saved" is an ESTIMATE and must be shown as one with `timeSaved.assumptions`: per submitted application with recorded steps, `user_settings.manual_overhead_seconds` (180) + `manual_seconds_per_field` (20) × fields filled, minus waits the user acted in (never below 0 per application).


## Overnight batch mode

Works through a queue while the user sleeps and writes a morning summary. Off by default. It only decides WHEN a queued run may be claimed: capacity, the daily run cap, the submit gate and the no-retry-after-Submit rule apply unchanged.

- Settings are `user_settings.overnight_*` (migration 0019): window as minutes after local midnight (default 23:00–07:00) in an IANA time zone (default America/New_York), nightly limit (10, 1–50), source `queued` | `queued_and_matches` with a fit threshold (80), parallel runs (2; effective value is the least of it, `MAX_ACTIVE_RUNS`, `MAX_RUNNERS`). Pure window math and validation: `domain/overnight.ts` (wall-clock, [start, end), may cross midnight; a night is named by the local date it started).
- Hold: `applications.overnight_hold` + `overnight_night` (the night it was released for). The run processor delays (`DelayedError`, no attempt used) a held run unless it is inside the window and released for that night. A USER transition to QUEUED (retry, "Open & finish") clears the hold. The reaper does not enqueue held, never-released applications.
- **`queueForTonight(db, userId, applicationId)`** (`db/overnight.ts`, owner-scoped) is what UI pages call: a QUEUED application is held, a FAILED one is retried (one daily slot) and held. Results: `held`, `not_found`, `overnight_off`, `not_queueable`, `daily_cap`; throws `SubmitUnknownError`. For a new link: `createApplication` inside `withRunSlot`, then `queueForTonight`, and do NOT enqueue a run job.
- Scheduler: queue `overnight`, every 2 minutes (`processors/overnight.ts`). In the window it releases held applications oldest first, then (if asked) queues fresh NEW matches at or above the threshold through `queueJobMatches` (`topMatchIds`: never LinkedIn/Indeed; the feed's auto-queue setting is separate). `overnight_runs.released` is taken atomically, so the nightly limit holds.
- Summary: one tick after the window ends (waits up to 20 min for runs still going), counts only, in `overnight_runs`, plus one `notifications` row (`kind = 'overnight'`), a push (`overnightMessage`) and, with `feed_email_alerts` on, an email. Nothing is sent for a night that released nothing.
- Quiet hours: with the mode on, `createPushSender` drops messages during the window unless `PushMessage.urgent` (confirmed submissions and the test button). This also covers runs the user started by hand.
- **Ready before you wake**: inside the window (mode on), a run reaching ANY handoff is parked as prepared at once (`parksAtHandoff`), after the unchanged auto-submit gate. This includes runs the user started by hand, but not one they are attending (already answered a handoff, fast lane, a consent given for it, or "Open & finish"; a run that came back by itself is not attended). CAPTCHAs, logins and Workday account creation are only parked, never attempted. A park that is refused (Submit on record) waits as usual. A multi-page form is parked at its first handoff, so "what's left" covers only that page.
- Morning push: "N applications ready to review" (N = the night's prepared) to `/review/batch`, which defaults to "Morning stack" (`morningStack`: closed postings last, then fit plus a few points for long-listed postings, then oldest) when something was parked last night.
- Turning the mode off keeps held applications held; "Run now instead" on `/profile` (Automation) releases them.

## ATS mirror

`/ats-mirror` (under More): an approximation of how a resume parser reads the default uploaded resume (PDF or DOCX) or an APPROVED tailored PDF, and what it likely misreads. No company's parser can be seen, and the page says so. No migration; nothing is stored, sent out or given to an AI, and no resume text, contact detail or posting is logged.

- `lib/ats-extract.ts`: pdf.js (`pdfjs-dist`, listed in `serverExternalPackages`; first 6 pages) and a small DOCX zip/XML reader. `lib/ats-mirror-load.ts` reads only the signed-in user's own file keys (`db/ats-mirror.ts`).
- Pure `domain/ats-mirror.ts`: reading order (top to bottom, left to right, so columns mix), headings, roles, dates, glyphs, columns, and a pass/warn/fail checklist (never a percentage). Contact details are masked before anything reaches the page. A missing location is information only ("intentionally omitted is fine").
- Keyword check (`domain/ats-keywords.ts`, on `resume-terms`): a Server Action compares an application's captured posting or pasted text: in the resume, only implied, or a gap. Gaps are never filled or suggested as something to claim.
- Limits: heuristics only, unverified against any real ATS; keywords are the technology vocabulary only; no OCR; DOCX is read by paragraph, without Word's layout.

## Job-fit simulator

`/job-fit` (under More) and a "Job fit" panel on the live page: how a quick recruiter skim would likely read the resume for one job, and ONE honest fix. A heuristic with pass / check / problem items, never a score. No model, no migration; nothing is stored, and resume or posting text is never logged.

- Pure `src/domain/job-fit-sim.ts`. Skim path: name, first education line, each role with its first 2 bullets (projects if there is no work), skills lines. Rubric: title/level, must-haves on the skim path, years (`extractMinYears`), location, sponsorship (`extractJobSignals`), numbers in first bullets, keyword coverage, readability. "A or B" asks count as one; preferred asks are not must-haves.
- Honesty: a fix may only move the user's own bullet, or name a term their work, projects, skills, education or certifications show (`isSupported`; titles, employers and the summary never back one), or a number they recorded. A term the data does not show is a gap, never a suggestion to claim it.
- `src/lib/job-fit-load.ts` is the owner-scoped read: default profile data (not the uploaded file) and, for an application with one, the APPROVED tailored version beside it (the fix is then about the tailored one). Pasted text wins over the captured posting.
- "Apply it to the tailored resume" (`components/job-fit/apply-fix.tsx`) is the one write: a bullet move, supported skill or the user's own number, into the latest DRAFT or APPROVED tailored resume (which becomes a DRAFT). The fix is recomputed on the server.
- "Best project for this job" (`domain/best-project.ts`): the user's projects ranked by posting technologies, then title words, with where the tailored resume puts it; no project reorder action exists.
- Not built: AI phrasing of the fix (the web app holds no FAST-provider key; it would need a worker job). Heuristics only, not checked against real recruiter behaviour.

## Company deep-dive

A one-screen brief on the live page (`components/company-brief`, "Generate brief") to read before submitting. It changes nothing on the application.

- Job `company-brief` on the `resume-tailor` queue (`processors/company-brief.ts`), WRITE provider under the AI caps; 20 per user per hour (`lib/company-brief-service.ts`).
- Sources: the captured posting (else the job link through Jina Reader, not stored), and `/`, `/about`, `/blog`, `/news` of the company's own site through the same reader (`JOB_POSTING_FETCH=false` turns reading off). No search engines, no third-party sites.
- Company host (`deriveCompanyHost`): the startup list's website for the job's board, else a job-link or posting-link domain that carries the company's name; never an ATS, aggregator or LinkedIn/Indeed/Glassdoor. Unclear = posting only.
- Honesty (`domain/company-brief.ts`): the model writes nothing about the user. A talking point names one of their bullets by id and the code prints that bullet; its angle is company-only (no "you", no experience claims). Unsupported numbers/technologies, unlisted products, headlines not copied from the blog/news page, contact details and foreign links are dropped. Stack signals are matched by code, not written by the model.
- Cache: Redis only, 7 days: per (user, application), plus the company half per (user, company host) when its site was read. Never log page text, prompts or briefs.
- Not verified against a live provider or real company sites.

## Skill-to-offer

`/skills` (under More): the technologies missing from the user's data that block the most good jobs, a weekend project to earn one, then a re-aim at those jobs.

**Honesty (never weaken):** a skill enters the user's data only through `finishPlan` (`db/skill-plans.ts`): the plan is finished by the user writing 1-3 bullets of their own (empty boxes, never prefilled; bullets copied from the plan are refused) and ticking that they did the work. That adds a project to `resume_facts` with the skill as its technology. AI writes plans, never claims; nothing from a plan reaches the profile or a resume.

- Gaps (pure `domain/skill-gaps.ts`): open NEW/SAVED/QUEUED matches from the last 60 days, `job_postings.signals.tech` (Workday has none), "shown" by the tailored resume's `isSupported` over `sourceText`. Ranked by fit-weighted good matches (fit >= 60) plus how many matches would cross the threshold (`user_settings.overnight_fit_threshold`, default 80) with the skill added to `scoreFit`. Top 3.
- `getFitProfile` also counts the technologies of `resume_facts` projects, so a finished project raises fit everywhere (jobs, alerts, auto-queue).
- Plans (`skill_plans`, migration 0025, one per user and skill; PLANNED, IN_PROGRESS, DONE, DROPPED) start from a template (`domain/skill-templates.ts`). Job `skill-plan` on the `resume-tailor` queue (WRITE provider, daily AI cap, 10 per user per day, fail closed without Redis) replaces it only while untouched. Sent: skill, project names and technologies, skill keywords. `ideaProblem` (`domain/skill-plan.ts`) refuses claims about the user, percentages or years of experience, markup, and any link but https to that skill's official docs (`DOC_HOSTS`); refused = the template stays. These are pattern checks, not proof.
- Starter: `/skills/<id>/starter`, owner-scoped, deterministic stored zip (`lib/zip.ts`): README, layout for the skill, `.gitignore`, MIT licence in the user's name. Nothing stored.
- Re-aim: after DONE, matches that score higher with the skill; "Queue the best K" (at most 5, fit >= 60, recomputed on the server, `queueJobMatches` with the daily cap, never LinkedIn/Indeed).
- "Top skill gap" link on `/jobs` and the Job fit panel.
- "Build it for a company" (`/skills`, and "Make a project for <Company>" on the Job fit panel): context only from a cached company brief, else the captured posting (`db/skill-companies.ts`, no fetching; also sent to the model), stored as `plan.company`; no skill = their technology the user already shows; an untouched plan for the skill is replaced; the idea may not name or link the company, and the starter README does only when ticked.

## Hiring-manager finder

"Who to contact" on the live page (`components/hiring-manager`), then "Write a note". No table: people live in Redis only, 7 days, per (user, application).

- **Sources, only:** the captured posting text, and `/`, `/about`, `/team`, `/careers` of the company's own site (`deriveCompanyHost`, through Jina Reader; `JOB_POSTING_FETCH=false` = posting only). Never LinkedIn, Indeed, Glassdoor, search engines, people-search or email-finder services (`isAllowedCompanyHost`). **No email address is ever guessed, built or collected**; addresses and phones are scrubbed from the text before anything reads it.
- Job `hiring-find` on `resume-tailor` (`processors/hiring-manager.ts`): patterns over the posting, then one WRITE call under the AI caps; 20 per user per hour. Code keeps a person only when name and title stand together verbatim in the named source (`verifyPerson`); the quote (at most 15 words) and confidence are set by code. At most 3. Heuristics, not checked on real company sites.
- "Search LinkedIn yourself" is a link built from company and role; the app never requests it. The user's own contacts at the company are listed first, linking to the referral flow.
- Job `hiring-note`: an ordinary `outreach_drafts` DRAFT (human approval to send; LinkedIn is copy-and-send). The user pastes the profile link or types the email. Sent to the model about the person: first name, title, company. Candidate facts are the AI step's without links or saved answers; output passes `parseReferralReply` and `unsupportedClaim`, else a template. It says "applied" only for a SUBMITTED application.
- Logs: ids, counts and codes only; never names, titles, emails or page text.

## Mock screening panel

A "Mock screening" card on the live and ready pages: three AI personas (recruiter skim, hiring manager, ATS-minded) say ADVANCE / MAYBE / PASS with up to 3 reasons and 2 suggestions. Labelled as AI opinion. No migration; it changes nothing on the application.

- Inputs (`db/screening-panel.ts`, owner-scoped): current attempt's run report answers, the approved tailored resume else the application's profile (no name, contacts or location), captured posting, company, role. `screeningAnswers` drops EEO/self-ID, passwords, files, contact details, pay, agreements' auto-acks and masked values.
- Job `screening-panel` on the `resume-tailor` queue: one WRITE call under the AI caps; 10 per user per day. Results in Redis for 7 days per (user, application, attempt, resume version); a finished one is not rerun.
- Honesty (`domain/screening-panel.ts`): a reason or suggestion with a number or technology outside the inputs is dropped; something only the posting names may appear only as a gap or an ask, never as "add X". Pattern checks, not proof.
- Knockouts (sponsorship, work authorization, citizenship, clearance, relocation, years) are rules, shown with or without a run.
- "Apply it" only links to the tailored resume card. Never log prompts, replies or answers.

## Fast-loop targeting

Favours companies that answer quickly and uses an early offer to hurry the others. Only the user's own records and one labelled guess; no outside company data. Migration 0027.

- `application_outcomes` (owner-scoped `db/outcomes.ts`): one row per application and stage (REPLIED, INTERVIEW, OFFER, REJECTED, WITHDRAWN), `at`, note (200), offer deadline, push marker. Submitted applications only. Rules (`domain/outcomes.ts`): progress never goes backwards, nothing follows Rejected/Withdrew, "Undo last update" fixes mistakes. UI: "Update status" on `/applications`, the live and ready pages. Never log notes.
- Speed (pure `domain/fast-loop.ts`), per `companyKey`: median days from `submitted_at` to first reply (rejections do not count) and to offer. Offer days win: fast <= 30, slow > 60; else reply days: fast <= 7, slow > 21. Without history, a startup-list company (matched through its board's postings) with a team of 50 or fewer, or unknown size, is "fast" with basis "small team", always worded as a guess.
- Targeting: "Fast loop" filter on `/jobs`; "Moves fast" tag with its basis on `/jobs` and `/applications`; a fast company's normal run gets one BullMQ priority step (`urgencyPriority`, never above 2, so never the fast lane).
- Early offer: with an open offer deadline, `/applications#nudge` lists other submitted applications (no offer, rejection or withdrawal, not at a company that made an offer). "Ask to speed up" saves an ordinary `outreach_drafts` DRAFT from a fixed template (no model): it says only that there is a deadline, never the other company, a date or an amount. Push `offerDeadlineMessage` (counts only, not urgent) once per offer; if no device receives it, a later save tries again. It is sent when the offer is saved, not on a schedule.

## Demo mode

For recording or screen sharing: `user_settings.demo_mode` (migration 0026, default off; `demo_hide_school`, `demo_hide_employers`). Toggle: the shell menu ("More") or `/profile` Automation -> "Privacy: demo mode" (`app/demo-actions.ts`, own user only; the page reloads). A "Demo mode" pill shows in the shell while on. Masks what is SHOWN only.

- Pure `domain/demo-mask.ts` (`createMasker`): the user's name, emails, phone, city, links, school and employers, plus anything shaped like an email, phone, street address or LinkedIn profile. Name -> Alex Rivera, `alex@example.com`, (555) 010-0199, Raleigh, NC, example.com links, street/postal removed; school and employers stay unless hidden; other people -> initials + "Contact", companies kept.
- **Every new page, route or action that shows personal data** calls `loadDemo(db, userId)` (`db/demo-mode.ts`) and passes its view model through `demo.mask()`. Data a client component re-reads through an action or poll must be masked there too.
- Never mask anything stored, queued, sent to the AI or the worker, or typed into a form. **Never prefill an editable control with a masked value**: render it read only or not at all (profile, tailored resume card, outreach drafts, contacts, saved search, inline fixes).
- Live page: opens on Highlights (masked labels) with a warning over the live browser, which shows real data and is NOT masked. Screenshots, evidence and links to stored files are left out; the resume preview route re-renders with the demo identity and never returns the stored file.
- Not covered: push messages (company, role and counts only), inputs the user types into, and what a form itself shows.
- The checks are patterns over known values: a nickname or a town that is not on the profile is not caught.

## Cover letters

Written only when a form asks for one (or the user asks), and used only after the user approves it, unless they opt in. Migration 0028.

- Settings (`user_settings.cover_letter_*`, "Cover letters" on `/profile`): `mode` off | when_required (default) | always_when_offered; `auto_use`, `include_links`, `include_contact` (all default off). Off = such fields are treated exactly as before.
- Detection (pure `isCoverLetterField`, `domain/cover-letter.ts`): a file or textarea field labelled as a cover letter (agent loop also: an upload zone the scan calls `cover`). Resume-or-letter, link and "do not include" wordings are not. Greenhouse, Ashby, Lever and the agent loop all hand such a field to `withCoverLetter` (`automation/cover-letter.ts`), before the AI step; an already filled field is never overwritten. Any new filler must do the same.
- What a run does: optional field with when_required = skipped. Else an APPROVED letter is used. None: required = `NEEDS_YOU` and the handoff says "Cover letter needed — review the draft", optional = skipped; a draft is queued if none exists. "Don't use one" (REJECTED) is respected. With `auto_use` the letter is written inline (60 s, run clock paused) and used only with ZERO findings; such a letter is reported as `AI_DRAFT`, so automatic submission's "allow AI essays" applies to it. A parked application replays the text the user had in the box.
- Writing: job `cover-letter` on the `resume-tailor` queue (`processors/cover-letter.ts`), WRITE provider under the AI caps, 20 per user per day (fail closed). Sent: the AI step's candidate facts without links or saved answers (never email, phone or address), worded as the APPROVED tailored resume when there is one; company, role, captured posting; the company-only half of a cached company brief (nothing is fetched). The model writes 3-4 body paragraphs (180-300 words); code adds "Dear Hiring Team,", the name and (opt-in) the user's own links.
- Honesty (never weaken): the whole reply is refused for any unsupported technology, number or attribution (`draft-claims`), placeholder, contact detail, link, capitalised name no source holds, or company sentence not drawn from the posting or brief. It is asked once more without them, then a fixed template of profile facts (always a warning finding, so never auto-used). Pattern checks, not proof: vague claims and lower-case invented facts can pass.
- Data: `cover_letters`, one per application (content, lint, DRAFT/APPROVED/REJECTED, `version` for compare-and-swap, `generation`, `form_state`). Owner-scoped (`db/cover-letters.ts`). Never log text.
- Review: card under the tailored resume card on the live page. Edits autosave and return to DRAFT; findings in the model's text are errors (block approval), in typed text warnings; "This is true — keep it" records the user's claim (never for placeholders, never in auto-use). Demo mode: masked and read only.
- PDF (`renderLetterPdf`, `lib/resume-pdf.ts`): the resume's Times style, name and letter; phone, email and city only with `include_contact`; never a street address.
- Approving while the run waits sends `SET_COVER_LETTER`; `processors/cover-letter-set.ts` re-checks user, attempt, status, letter id, version and APPROVED, and refuses while live-view input is recent. A Greenhouse file input that is gone after an upload is not reopened (no "Remove file" click): the card says to add it by hand.
- Not verified against a live provider or live job sites.

## X-ray and batch runs

Forms are read before filling, the user is asked once, then similar runs go back to back. Migration 0032.

**Read** (`worker/xray/`, queue `xray`; one browser read at a time, concurrency 3 so published questions pass a waiting or running read)
- Order: Greenhouse's published questions (`lib/greenhouse-questions.ts`, fixed host, no runner; other ATSs publish none we rely on), else a LOOK-ONLY visit: adapter enumeration for Ashby / Lever / Greenhouse, the agent loop's scan elsewhere (and when an adapter finds no form). Page one only when there is a Next.
- The look re-reads a page replaced under it (client redirects) and follows an Apply that opens a tab. `xray.visit_failed` logs `stage` and `code` (`xray/failure.ts`), never the message or address.
- **Never weaken:** the visit gets only `lookOnly(page)` (`look-page.ts`): GET navigation, reads, allowlisted in-page readers, and `press` for Apply / Apply Manually / application tab / cookie Reject. No type, upload, select, tick, key, Next, Submit, sign-in or account creation. CAPTCHA, sign-in, block page or privacy notice (`PRIVACY_NOTICE`; never agreed to here, whatever the user's switch) = stop, never retried. Never LinkedIn/Indeed/Wellfound/Work at a Startup.
- Runner `applyos-look-<id>` (`container.ts`): label `applyos.kind=look`, no app id label (the reaper kills it only past its 3 min deadline or when exited; capacity counts it). 2 min cap (container start included), yields at once to fast lane or a drain, always removed; leftovers removed at worker start. `XRAY_DAILY_LIMIT` (40 visits per user per UTC day, fail closed). Not counted against the daily run cap.
- `form_xrays` (one per application, 30 days): scrubbed labels, kinds, option texts, required, page. NEVER values. Coverage `complete` / `first_page` / `remembered` (user's own reports on the same site; question bank for other/Workday hosts) / `not_readable`.

**Answers** (`domain/xray.ts` `questionStatus`, judged at read time with the fillers' own mapper, learned answers, setup answers, cover letter setting, AI blocklist): ready / draft / ask / yours (with a setup or permission link) / skip. EEO, signatures, codes, consents, pay follow the existing rules.

**Fair turns** (pure `domain/look-turns.ts`, one per worker process, consulted in the serialized claim of `run-capacity.ts`)
- Idle runner and no run ready: read. A read 2 min old is "due": it takes the next free runner ahead of ordinary runs; a run that sees the runner free stands aside (rechecks in 5 s), for at most 20 s if the read never comes. At most 2 such reads (no new one after 3 min of reading) between two ordinary runs.
- Never ahead of fast lane, never preempting a run (running or waiting for the user), never during a drain. Reads for held-overnight applications use idle time only.
- "Waiting to read the form" (QUEUED) vs "Reading the form…" (LOOKING). `xray.wait {reason: no_slot|run_ahead|drain, waitedMs}` at most once a minute per application, in "Copy details for support" with `xray.read` / `xray.visit_failed`.

**Waiting** (`worker/xray/gate.ts`, inside the run processor): new ordinary applications only (not fast lane, overnight-held, retried). Waits for the read (max 30 min: five new forms on one runner need about 25), then for answers up to `user_settings.xray_wait_minutes` (30, 0-240). Every error = run now. `xray_enabled` ("Read forms first", `/profile` Automation, default on). A sweeper reads queued applications nobody has read.
- UI: its questions are answered in "One deck of questions"; "Form read: N of M ready" with "Run anyway" on `/applications` and the live page. A finished read with something to ask calls the deck push.

**Batch** (`domain/batch-runs.ts`, `db/xray-batch.ts`): a waiting job like the last claimed one (ATS or host) rechecks up to 2 s sooner, never more than one urgency step. Group of 3+ of one family: the first is a test. Form not found, stuck on page one, blocked or 3+ fields that would not stick = the rest are held 6 h (`batch_canaries`), with "Run one more test" / "Run anyway" and one push. Needing an answer never holds. Submission rules are unchanged.

Limits: not run on live sites or a real runner; employer-specific "our / this role" questions and Workday entry rules are not answered ahead.

## Answer receipt and "This is wrong"

- **Receipt**: report entries carry optional `from` (`domain/fill-report.ts`: rule, matched /setup question, read-as wording, closest match, where a past answer was typed, earlier, corrected, site vs profile). The run adds it with `withReceipt`; `sourceLine` (`domain/answer-source.ts`) words it in one muted line, and older reports still read. `needsCheck` entries are grouped "Check these". A field already filled when the run looked is read and shown through the sanitizer (`automation/page-value.ts`; never self-ID); a clear difference from the rules' answer flags "check", nothing is overwritten.
- **Corrections** (`answer_corrections`, migration 0036; pure `domain/corrections.ts`, `db/corrections.ts`): per user + scrubbed label + kind (+ options hash for a wrong pick). ANSWER / ASK / BLANK. A correction comes before rules, intent, equivalence, learned answers, replay and AI in all four fillers (`ctx.corrected`; a new filler must call it) and X-ray. Only an answer the user typed for this application beats "ask me". Already-filled fields are never overwritten. ANSWER is stored only where a learned answer may be (never EEO, secrets, private screening, home address, attestations, entry panels): else ASK. Values are encrypted with the report key ring; without it the effect is ASK. Never sent to AI; log `answer.corrected {reason, source}` only.
- **This is wrong** (`lib/wrong-answer.ts`, owner-scoped, refused in demo mode; live, ready and batch review cards): fixes this form through the Change path, or takes a prepared answer off (`clearPreparedAnswer`; a live field cannot be blanked from here); "out of date" updates the saved answer after an old -> new confirm (then no correction is kept); offers the same fix, on a tap, to other waiting / prepared forms with the same answer; submitted ones are only listed. The nightly digest gets scrubbed label, host, route and reason.

## Only forms it can finish

A new job on a site ApplyOS keeps failing to finish is held, not started. Nothing is failed, hidden, deleted or submitted by this. Migration 0037.

- Pure `domain/site-readiness.ts`. Family = the job system by vendor domain, else the host; board = one company on a shared system (a company's own Greenhouse page is its host). Each attempt of the run processor is classified from codes and counts: FINISHED (submitted, proven, or filled with only the user's questions left; required fields that would not stick count against the site only when 3+ and over a quarter of filled + failed, or nothing was filled), USER_ONLY (sign-in, CAPTCHA, notice, only questions: counts neither way), COULD_NOT, BLOCKED; network, cancel, closed posting, lost runner / worker and drain are not stored.
- Not ready = 2+ applications failed since the last finished one, with a failure from the current `FILLER_GENERATION` in the last 14 days (2 current ones, or 1 current after 2 old ones). **Raise `FILLER_GENERATION` when a filler change could make a failing site work.** A board's own verdict comes first; a shared system needs failures on 2 boards. BLOCKED twice = "This site blocks automated browsers".
- This job's form read (`form_xrays`, stamped with the generation) holds it too: `not_readable` with NO_FORM / BLOCKED on a site never finished.
- Table `site_outcomes` (owner-scoped, `db/site-readiness.ts`; hosts and codes only; 90 days), written fire-and-forget when an attempt ends or parks. Runs ended by the reaper or startup recovery write nothing.
- Held (`heldForReadiness`, computed, never stored): QUEUED, `attempt_count` 0, never started, not fast lane, no `run_anyway`. The run job delays 30 min before the form read's wait: no slot, no attempt, no extra daily-cap use. It takes no overnight night slot or parallel place, and does not count as claimable. Any error = run as usual. A closed posting still ends it (`POSTING_CLOSED`).
- Recovery: once old failures stop counting, one held job per site runs at a time until a result settles it.
- Auto-queue, first-hour and overnight's matches skip not-ready sites (`skipNotReady`; history only); alerts are unchanged; the user's own queueing is never refused.
- UI: "Not ready yet" with the reason, "Apply yourself" and "Run anyway" (`runAnywayAction`, refused in demo mode) on `/applications` and the live page; the same words on `/review`'s Queued list; a tag on `/jobs`; "Sites" on `/insights`. Never in "needs you" counts, and nothing is asked about a held job (question deck, its counts and push; a failed check asks as before).
- Limits: a multi-page form that stops at a later question counts as finished; history is per user; not run on live sites.

## Live-run fixes (generation 5)

- A combobox whose rule needs the list reads the WHOLE list (not only what a typed word leaves): no-clearance, "Other/Not Applicable", numbered citizen options, years of experience.
- `automation/reveal.ts`: the adapters enumerate once more (max 2 rounds) for questions an answer brings up (race after Hispanic/Latino).
- A "Please specify" box under an "Other" referral source gets the saved source in words (rules only).
- Code pages: "sent to <address>" counts as emailed; a code pop-up is judged by its own boxes; without an inbox the handoff says to connect one.
- An attempt stopped at a wall, or with nothing filled, carries the report of the earlier attempt that filled the most (`keepFurthest`).
