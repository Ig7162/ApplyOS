# Self-improving ApplyOS

Every night the server lists what went wrong in the last 24 hours, opens a GitHub issue, and an AI agent turns it into a
pull request. **You review and merge it. Nothing merges or deploys by itself.** Merging into `claude/updates` does deploy:
the auto-updater on your server pulls it.

```
server (ops, 03:30) -> GitHub issue -> "Claude nightly fix" workflow -> pull request -> you merge -> auto-updater
```

## What leaves your server

Site names (host only), error codes, counts, form question labels and, for dropdowns that had no matching option, a few
of the options offered. Never answers, names, emails, phone numbers, resume text, self-identification (EEO) data or full
links. Question labels come from job pages, so read an issue before assuming it holds nothing odd. **On a public
repository everyone can read these issues, including which employers' sites you applied to: use a private repository.**

## Setup (once)

1. **Branch.** Make sure `claude/updates` exists on GitHub. The workflow file must also be on the default branch
   (GitHub only starts issue workflows from there).
2. **Labels.** In the repository, create the labels `applyos-digest` and `claude-fix`.
3. **Issues token.** GitHub -> Settings -> Developer settings -> Fine-grained tokens -> Generate. Repository access: only
   this repository. Permissions: **Issues: Read and write**, nothing else. Create it from your own account: the workflow
   only acts on issues opened by the repository owner. Do not reuse `GIT_UPDATE_TOKEN`.
   - Optional: adding **Pull requests: Read** lets `/system` show how many fix PRs are open. Without it you get the link.
4. **API key.** Create a key at console.anthropic.com and add it as a repository secret: Settings -> Secrets and variables
   -> Actions -> `ANTHROPIC_API_KEY`. **Every run costs money.** Set a monthly spend limit in the Anthropic console.
5. **Let Actions open PRs.** Settings -> Actions -> General -> Workflow permissions: tick "Allow GitHub Actions to create
   and approve pull requests".
6. **Protect the branch.** Settings -> Branches (or Rulesets), for `claude/updates`: require a pull request and one
   approval before merging. This is what stops anything else from deploying without you. (Private repositories on the
   free plan may not offer it; then only you should have write access.)
7. **Server `.env`:**

   ```
   IMPROVE_DIGEST_ENABLED=true
   IMPROVE_DIGEST_HOUR=3                 # sent at HH:30
   TZ=America/New_York                   # the hour is in this time zone; default UTC
   GITHUB_ISSUES_TOKEN=github_pat_...
   GITHUB_REPO=Ig7162/ApplyOS
   ```

   Then run `pnpm runtime:up` once (new settings need the containers recreated), and restart the website.

If today's hour has already passed when you switch it on, the first digest goes out within a minute. A quiet day makes no
issue.

## Reviewing and merging a PR

1. Open it from `/system` ("Open fix PRs") or the repository's Pull requests tab. The title is `Nightly fix: <date>`.
2. Check the `nightly-fix/checks` mark. Red means typecheck, lint or tests failed: do not merge. Pull requests opened by
   Actions do not start the `CI` workflow by themselves; this mark runs the same checks.
3. Read the whole diff. Reject anything that loosens a safety rule, touches when the app submits, or that you do not
   understand. Treat it like code from a stranger.
4. Merge. The auto-updater picks it up within a few minutes (see `/system`).

The workflow throws a fix away if it changes anything outside `src/` and `docs/`, or a protected area (automatic
submission, encryption, sign-in, the runner sandbox, `src/ops`, `src/gateway`, the database schema). That list is in
`scripts/ci/check-fix-patch.sh`. The list is a backstop, not a review.

To run it again for an issue: Actions -> Claude nightly fix -> Run workflow, with the issue number.

## Switching it off

- Stop digests: `IMPROVE_DIGEST_ENABLED=false` in `.env`, then `pnpm runtime:up`.
- Stop fixes (and spending): Actions -> Claude nightly fix -> Disable workflow, or delete the `ANTHROPIC_API_KEY` secret.
- Stop deploys: turn auto-update off on `/system`.
