#!/usr/bin/env bash
# Run on the Mac, in the applyos checkout: copies the database, uploaded resumes and .env to the server.
# REPLACES the server's data (the server keeps a dump of what it had). Never prints .env contents.
#   bash scripts/server/migrate-from-mac.sh <tailscale-host> [user]
set -euo pipefail

die() {
  echo "ERROR: $*" >&2
  exit 1
}

TMP=""
REMOTE=""
TARGET=""

# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  [ -z "$TMP" ] || rm -rf "$TMP"
  # shellcheck disable=SC2029 # expanded here on purpose; REMOTE is a mktemp path
  [ -z "$REMOTE" ] || ssh "$TARGET" "rm -rf '$REMOTE'" || echo "WARNING: delete $REMOTE on the server yourself (it holds .env)" >&2
}

count() {
  docker compose exec -T postgres psql -U applyos -d applyos -tAc "select count(*) from $1" | tr -d '[:space:]'
}

main() {
  [ "$#" -ge 1 ] || die "usage: $0 <tailscale-host> [user]"
  TARGET="${2:-ubuntu}@$1"
  cd "$(dirname "${BASH_SOURCE[0]}")/../.."
  [ -f .env ] || die "no .env here"
  docker compose exec -T postgres pg_isready -U applyos >/dev/null || die "Postgres is not running: pnpm services:up"

  local storage answer
  storage="$(sed -n 's/^STORAGE_DIR=//p' .env | tail -n1 | tr -d "\"'\r")"
  storage="${storage:-.data/uploads}"

  cat <<NOTE
This stops the worker and ops here (so two copies never apply or email at once), then REPLACES the data on $TARGET
with this Mac's. Also stop your website here (Ctrl+C) and any "pnpm worker:dev".
EEO_ENCRYPTION_KEY travels in .env and must stay identical, or saved EEO answers cannot be read. Keep a backup of it.
NOTE
  read -r -p "Type yes to continue: " answer
  [ "$answer" = "yes" ] || die "cancelled"

  ssh "$TARGET" 'test -f applyos/scripts/server/restore-on-server.sh' || die "run setup-server.sh on the server first"
  docker compose --profile runtime stop worker ops gateway

  umask 077
  TMP="$(mktemp -d)"
  trap cleanup EXIT
  docker compose exec -T postgres pg_dump -U applyos -d applyos -Fc >"$TMP/db.dump"
  mkdir -p "$storage"
  # COPYFILE_DISABLE: no macOS "._" files in the archive.
  COPYFILE_DISABLE=1 tar -czf "$TMP/uploads.tar.gz" -C "$storage" .
  cp .env "$TMP/env"

  local users applications files
  users="$(count users)"
  applications="$(count applications)"
  files="$(find "$storage" -type f ! -name '._*' ! -name .DS_Store | wc -l | tr -d '[:space:]')"

  REMOTE="$(ssh "$TARGET" 'mktemp -d "$HOME/applyos-migrate.XXXXXX"')"
  scp -q "$TMP/db.dump" "$TMP/uploads.tar.gz" "$TMP/env" "$TARGET:$REMOTE/"
  # shellcheck disable=SC2029
  ssh -t "$TARGET" "bash applyos/scripts/server/restore-on-server.sh '$REMOTE'"

  echo
  echo "This Mac had: users=$users applications=$applications uploaded_files=$files"
  echo "The server's numbers above should match. Then turn this Mac's stack off: docker compose --profile runtime down"
}

main "$@"
exit
