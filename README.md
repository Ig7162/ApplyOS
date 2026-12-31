<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.svg">
    <img src="docs/assets/hero-light.svg" width="880" alt="ApplyOS. It fills out the application, you press Submit. Illustration of a form filled for a made-up candidate, stopping for review.">
  </picture>
</p>

# ApplyOS

**ApplyOS fills out job applications in a real browser while you watch, then stops so you can review and press Submit.**

[![CI](https://github.com/Ig7162/ApplyOS/actions/workflows/ci.yml/badge.svg)](https://github.com/Ig7162/ApplyOS/actions/workflows/ci.yml)

**Built with** TypeScript · Next.js · React · Tailwind CSS · PostgreSQL · Drizzle · Redis · BullMQ · Playwright · Docker

Job forms ask the same questions in endlessly different words. The hard part turned out to be everything around the typing: opening untrusted pages safely, keeping an AI honest, and never sending something the user didn't mean to send.

## What it does

- **Fills the form.** Dedicated fillers handle Greenhouse, Lever and Ashby. A general one works through forms it hasn't seen before, page by page.
- **Lets you watch and step in.** The browser streams live to the app. When a run pauses for you, you can take the mouse and keyboard, from a laptop or a phone.
- **Shows where answers came from.** Your profile, a saved answer, a rule or an AI draft, with anything uncertain marked for you to check.
- **Asks once.** A question that is open on five applications is asked one time, and the answer goes to all five.
- **Stops before Submit.** Sending is your tap. Automatic submission exists, but it is off by default and has to pass its own set of checks.

It also reads public company job boards to find matching roles, tailors a resume to a posting, and drafts outreach emails that are only sent after you approve them.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
    <img src="docs/assets/architecture-light.svg" width="880" alt="Architecture diagram: browser, Next.js app, Postgres, Redis queue, worker, live-view gateway, and a disposable browser container that can only reach job sites through an egress proxy.">
  </picture>
</p>

1. You paste a job link. The Next.js app saves it and puts a run on the queue.
2. The worker starts a fresh container with its own Chromium and drives it with Playwright.
3. Each question goes to **rules and saved answers first**. An AI model only sees what is left, and code checks what it says.
4. Whatever only you can answer, the run asks you. Then it re-reads the finished form and waits for your review.

The AI is never asked about pay, security clearance, legal consents or demographic questions.

## Five problems worth reading the code for

**1. Keeping the AI honest.** A model asked "Do you have three years of Go?" can happily pick Yes. ApplyOS treats every pick as a claim: experience, years, degrees and technologies have to be backed by the candidate's own data, or the answer is refused and the question goes to the person.
→ [`choice-claims.ts`](src/domain/choice-claims.ts)

**2. Never applying twice.** If a worker crashes just after clicking Submit, a retry could send a second application. So the attempt is committed to Postgres *before* the click. After a crash, the run is marked "may have been submitted", and only the user can start it again.
→ [`submissions.ts`](src/db/submissions.ts) · [`application-transitions.ts`](src/db/application-transitions.ts)

**3. Sharing a mouse safely.** "View only" in a remote-desktop client is just a setting in the page. Here a separate gateway reads the remote-desktop protocol itself and drops mouse and keyboard messages unless this user holds control and the run is waiting for them. Access tokens work once and expire in five minutes.
→ [`rfb-filter.ts`](src/gateway/rfb-filter.ts)

**4. Opening pages I don't trust.** Every run gets a throwaway container with a read-only disk, no Linux capabilities and no published ports. Its network has no direct route to the internet. The only way out is a proxy that refuses private addresses and cloud metadata.
→ [`spec.ts`](src/worker/docker/spec.ts) · [`squid.conf`](docker/egress-proxy/squid.conf)

**5. Knowing whether a change helped.** Form filling is easy to demo and hard to measure. I turned the questions from 36 real public job postings into practice forms with the right answers written down, so every change gets a score.
→ [`practice-forms/`](src/worker/automation/practice-forms)

## Results

| 36 practice forms | Before | After |
| --- | ---: | ---: |
| Forms finished | 16 | **36** |
| Wrong answers | 6 | **0** |

Of the 36, 18 finish without asking anything and 18 stop for a question only the candidate can answer. The test suite fails if a change adds a wrong answer or a missed required field.

These scores come from the same forms the fixes were written against, on simulated pages. Live sites are harder, and many runs there still stop for a sign-in, an unusual control or a question that needs a person.

The full suite has more than 4,200 tests, including ones that use an in-memory Postgres, a real Redis and a real Chrome. CI runs all of it on every pull request, along with type checks, linting and a migration check.

## Status

ApplyOS is a working personal project that runs on one small server. It isn't a hosted product, and I wouldn't open it to strangers yet: email verification, malware scanning for uploads and stronger container isolation come first.

I built it with [Claude Code](https://claude.com/claude-code) as my coding partner. I decide what gets built, set the safety rules it works under, and merge every pull request. Those rules, and the reasoning behind them, are in [CLAUDE.md](CLAUDE.md).

## Run it locally

You need Node 22, pnpm and Docker.

```bash
pnpm install
cp .env.example .env     # then replace the dev-only secrets; the file explains each setting
pnpm services:up         # Postgres, Redis and a local mailbox
pnpm db:migrate
pnpm runner:build        # the browser image
pnpm runtime:up          # worker, gateway, proxies and a practice job site
pnpm dev                 # http://localhost:3000
```

Sign up, save a profile, then try a run against the practice site instead of a real employer:

```bash
pnpm dev:seed --email you@example.com    # prints an application id
pnpm dev:enqueue <id>
```

`pnpm doctor` checks every service and prints the fix for whatever is wrong. `pnpm test` runs the tests, and `pnpm score:forms` prints the practice scores. AI answers are optional and stay off until you add a provider key.

## Go deeper

- [Architecture, data model and security rules](CLAUDE.md)
- [Hosting it on an Azure VM](docs/azure-hosting.md) or [Oracle Cloud](docs/oracle-hosting.md)
- [How failures become reviewed fixes](docs/self-improving.md)
