# ApplyOS

Autonomous job application and recruiter outreach platform. See [CLAUDE.md](CLAUDE.md) for architecture and conventions.

## Local setup

```bash
pnpm install
cp .env.example .env
pnpm services:up      # Postgres + Redis via Docker
pnpm db:migrate
pnpm db:smoke         # optional: verify DB constraints
pnpm dev
```
