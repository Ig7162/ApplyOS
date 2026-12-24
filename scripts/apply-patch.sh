#!/usr/bin/env bash
# Usage: scripts/apply-patch.sh <path-to.tar.gz>
# Extracts a patch into the repo, installs/migrates if needed, lets the running services hot-reload (recreating them only
# when docker-compose.yml or package.json changed), and proves the new worker is running. Everything is inside main() so a patch that replaces this file cannot change it mid-run.
set -euo pipefail

die() {
  echo "❌ $*" >&2
  exit 1
}

die_with_logs() {
  echo "❌ $*" >&2
  echo "Last 20 worker log lines:" >&2
  docker compose logs --tail 20 worker >&2 || echo "(could not read the worker logs)" >&2
  exit 1
}

main() {
  [ "$#" -eq 1 ] || die "usage: $0 <path-to.tar.gz>"
  local archive="$1"
  # `pnpm run` starts in the package root; INIT_CWD is where the command was typed.
  case "$archive" in
    /*) ;;
    *) archive="${INIT_CWD:-$PWD}/$archive" ;;
  esac
  [ -f "$archive" ] || die "no such file: $archive"

  local root
  root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  cd "$root"

  local list types
  list="$(tar -tzf "$archive")" || die "not a readable .tar.gz: $archive"
  # Here-strings, not pipes: with pipefail, `grep -q` closing a pipe early can hide a match.
  if grep -qE '^/|(^|/)\.\.(/|$)' <<<"$list"; then
    die "refusing the archive: it has absolute paths or '..' entries"
  fi
  # A link inside an archive can point outside the repo, so none are accepted.
  types="$(tar -tvzf "$archive")" || die "not a readable .tar.gz: $archive"
  if grep -qE '^[lh]' <<<"$types"; then
    die "refusing the archive: it has symbolic or hard links"
  fi

  # The supervisors in the containers do not reload while this file exists: files, packages and database change first.
  touch .reload-hold
  trap 'rm -f "$root/.reload-hold"' EXIT

  tar -xzf "$archive" -C "$root" || die "extracting failed"
  local build
  build="$(date -u +%Y%m%dT%H%M%SZ)"
  echo "$build" >.build-id

  if grep -qE '^(\./)?(package\.json|pnpm-lock\.yaml)$' <<<"$list"; then
    pnpm install --frozen-lockfile || die "pnpm install failed; fix it, then: docker compose --profile runtime up -d --force-recreate"
  fi
  if grep -qE '^(\./)?drizzle/.*[^/]$' <<<"$list"; then
    pnpm db:migrate || die "database migration failed"
  fi
  rm -f .reload-hold

  # Hot reload covers src/. Containers are only recreated when what they are built from changed.
  local up=(docker compose --profile runtime up -d)
  if grep -qE '^(\./)?docker/(egress-proxy|ops)/' <<<"$list"; then
    up+=(--build)
  fi
  "${up[@]}" || die_with_logs "docker compose up failed"
  # Only a changed compose file, dependency list or the supervisor itself needs new containers.
  if grep -qE '^(\./)?(docker-compose\.yml|package\.json|pnpm-lock\.yaml|src/ops/supervisor\.ts)$' <<<"$list"; then
    docker compose --profile runtime up -d --force-recreate worker gateway ops || die_with_logs "recreating the services failed"
  fi

  echo "Waiting for the worker (build $build)..."
  local logs deadline=$((SECONDS + 400)) # the old worker may drain for 3 minutes first
  while :; do
    logs="$(docker compose logs --since 4m worker 2>&1)" || logs=""
    if grep -F "\"build\":\"$build\"" <<<"$logs" | grep -F '"worker started"' >/dev/null; then
      break
    fi
    [ "$SECONDS" -lt "$deadline" ] || die_with_logs "the worker did not start build $build within 400 s"
    sleep 2
  done

  echo "✅ worker running build $build"
  echo "Now restart the website: Ctrl+C in its terminal, then pnpm build && pnpm start"
}

main "$@"
exit
