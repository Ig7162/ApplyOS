#!/usr/bin/env bash
# Runs inside the "web" container: install, build, serve. When .build-id changes (the auto-updater writes it after a pull
# or a rollback) it stops the site, re-reads this file and starts over, so the site is down while it rebuilds.
# A failed build puts the previous one back.
set -euo pipefail

PREVIOUS=/tmp/next-previous

build_id() { cat .build-id 2>/dev/null || true; }
# The updater holds reloads while files and packages are half changed; a hold older than 10 minutes is ignored.
held() { [ -n "$(find .reload-hold -mmin -10 2>/dev/null)" ]; }

clear_next() { find .next -mindepth 1 -maxdepth 1 -exec rm -rf {} +; }

# The Next build alone can exhaust a 4 GB machine; cap its heap there (same threshold as configure-env.sh).
next_build() {
  if [ "$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)" -le 5242880 ]; then
    NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=1536" pnpm build
  else
    pnpm build
  fi
}

build() {
  rm -rf "$PREVIOUS"
  if [ -f .next/BUILD_ID ]; then cp -a .next "$PREVIOUS"; fi
  if next_build; then
    rm -rf "$PREVIOUS"
    return 0
  fi
  [ -d "$PREVIOUS" ] || return 1
  echo "web: build failed; serving the previous build" >&2
  clear_next
  cp -a "$PREVIOUS/." .next/
}

main() {
  cd "$(dirname "${BASH_SOURCE[0]}")/../.."
  while held; do sleep 2; done

  local built pid
  built="$(build_id)"
  corepack enable
  pnpm install --frozen-lockfile
  build

  BUILD_ID="$built" node_modules/.bin/next start -H 0.0.0.0 -p 3000 &
  pid=$!
  # shellcheck disable=SC2064 # expand pid now
  trap "kill $pid 2>/dev/null || true; wait $pid || true; exit 0" TERM INT

  while kill -0 "$pid" 2>/dev/null; do
    sleep 5 &
    wait $! || true
    if [ "$(build_id)" != "$built" ] && ! held; then
      echo "web: new build id; rebuilding"
      kill "$pid" 2>/dev/null || true
      wait "$pid" || true
      exec bash scripts/server/web-run.sh
    fi
  done
  echo "web: the server exited" >&2
  exit 1
}

main "$@"
# Never read past here: the file may have been replaced by an update while main ran.
# shellcheck disable=SC2317
exit
