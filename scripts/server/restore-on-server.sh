#!/usr/bin/env bash
# Run on the server by migrate-from-mac.sh: restores <dir>/db.dump, <dir>/uploads.tar.gz and <dir>/env.
# Never prints .env contents.
set -euo pipefail

die() {
  echo "ERROR: $*" >&2
  exit 1
}

psql_count() {
  docker compose exec -T postgres psql -U applyos -d applyos -tAc "select count(*) from $1" | tr -d '[:space:]'
}

main() {
  [ "$#" -eq 1 ] || die "usage: $0 <dir>"
  local dir="$1" f
  for f in db.dump uploads.tar.gz env; do [ -f "$dir/$f" ] || die "missing $dir/$f"; done
  cd "$(dirname "${BASH_SOURCE[0]}")/../.."
  # Over SSH right after setup, this login may not have the docker group yet.
  if ! docker info >/dev/null 2>&1; then
    exec sg docker -c "$(printf 'bash %q %q' scripts/server/restore-on-server.sh "$dir")"
  fi

  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  local stamp
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  docker compose --profile runtime stop web worker gateway ops
  docker compose up -d --wait postgres redis

  # .env: the Mac's secrets and keys, then this server's own settings on top.
  local token
  token="$(sed -n 's/^GIT_UPDATE_TOKEN=//p' .env | tail -n1 | tr -d "\"'\r")"
  cp -p .env ".env.before-migrate-$stamp"
  install -m 600 "$dir/env" .env
  if grep -Eq '^GIT_UPDATE_TOKEN=.+' .env; then token=""; fi
  GIT_UPDATE_TOKEN="$token" bash scripts/server/configure-env.sh

  local backup="$HOME/applyos-before-restore-$stamp.dump"
  (umask 077 && docker compose exec -T postgres pg_dump -U applyos -d applyos -Fc >"$backup")
  echo "Previous server database saved to $backup"

  # An empty database, so nothing newer on the server is left behind to collide with the restore.
  docker compose exec -T postgres dropdb -U applyos --force applyos
  docker compose exec -T postgres createdb -U applyos applyos
  docker compose exec -T postgres pg_restore -U applyos -d applyos --clean --if-exists --no-owner --exit-on-error <"$dir/db.dump"
  pnpm db:migrate

  # The containers run as root, so the files are root's, private to it.
  sudo mkdir -p .data/uploads
  sudo tar -xzf "$dir/uploads.tar.gz" -C .data/uploads --no-same-owner
  sudo chown -R root:root .data/uploads
  sudo chmod 700 .data/uploads

  docker compose --profile runtime up -d --force-recreate --wait web worker gateway ops
  echo "Server now has: users=$(psql_count users) applications=$(psql_count applications) uploaded_files=$(sudo find .data/uploads -type f ! -name '._*' ! -name .DS_Store | wc -l | tr -d '[:space:]')"
}

main "$@"
exit
