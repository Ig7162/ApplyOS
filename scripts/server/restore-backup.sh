#!/usr/bin/env bash
# Run on the server as the ubuntu user: REPLACES the database and uploaded files with those of one backup.
# What the server had is saved first as /var/backups/applyos/pre-restore-<time>/. .env is not touched.
#   bash scripts/server/restore-backup.sh /var/backups/applyos/<time>
set -euo pipefail

LOCK_FILE="${LOCK_FILE:-/run/applyos-backup.lock}"

die() {
  echo "ERROR: $*" >&2
  exit 1
}

psql_value() {
  docker compose exec -T postgres psql -U applyos -d "$1" -v ON_ERROR_STOP=1 -tAc "$2" | tr -d '[:space:]'
}

main() {
  [ "$#" -eq 1 ] || die "usage: $0 <backup dir>   (list them: sudo ls /var/backups/applyos)"
  [ "$(id -u)" -ne 0 ] || die "run as the ubuntu user, not root; it uses sudo where needed"
  local dir
  dir="$(sudo realpath -e -- "$1")" || die "no such directory: $1"
  cd "$(dirname "${BASH_SOURCE[0]}")/../.."
  [ -f .env ] || die "no .env here; run setup-server.sh first"
  # Right after setup, this login may not have the docker group yet.
  if ! docker info >/dev/null 2>&1; then
    exec sg docker -c "$(printf 'bash %q %q' scripts/server/restore-backup.sh "$dir")"
  fi

  local f
  for f in db.dump uploads.tar.gz manifest SHA256SUMS; do
    sudo test -f "$dir/$f" || die "missing $dir/$f"
  done
  for f in db.dump uploads.tar.gz; do
    sudo grep -qE "^[0-9a-f]{64}  $f\$" "$dir/SHA256SUMS" || die "SHA256SUMS does not list $f"
  done
  # shellcheck disable=SC2016 # $1 is expanded by the inner shell
  sudo sh -c 'cd "$1" && sha256sum --check --strict --quiet SHA256SUMS' sh "$dir" ||
    die "checksum mismatch: this backup is damaged, nothing was changed"
  echo "Checksums OK. This backup:"
  sudo cat "$dir/manifest"

  cat <<NOTE

This REPLACES the server's database and uploaded files with that backup. Anything newer is lost from the live app
(a safety copy is saved first). ApplyOS will not remember applications submitted since the backup, so automatic
submission is switched off; check your email before applying to those again.
NOTE
  local answer
  read -r -p "Type yes to continue: " answer
  [ "$answer" = "yes" ] || die "cancelled"

  # The same lock as the nightly backup, so the two never overlap.
  sudo touch "$LOCK_FILE"
  sudo chmod 644 "$LOCK_FILE"
  exec 9<"$LOCK_FILE"
  flock -n 9 || die "a backup or another restore is running; try again when it is done"

  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  pnpm install --frozen-lockfile
  docker compose --profile runtime stop web worker gateway ops
  trap 'echo "RESTORE DID NOT FINISH: the app is stopped. Fix the error above and run this again." >&2' EXIT
  docker compose up -d --wait postgres redis

  # Missing only if an earlier restore stopped between dropping and creating it.
  if [ "$(psql_value postgres "select count(*) from pg_database where datname = 'applyos'")" = 1 ]; then
    sudo env APPLYOS_BACKUP_LOCKED=1 APP_DIR="$PWD" bash scripts/server/backup.sh --pre-restore
  fi

  docker compose exec -T postgres dropdb -U applyos --force --if-exists applyos
  docker compose exec -T postgres createdb -U applyos applyos
  sudo cat "$dir/db.dump" |
    docker compose exec -T postgres pg_restore -U applyos -d applyos --no-owner --exit-on-error
  pnpm db:migrate
  # The record that guards against submitting twice went back in time with everything else.
  psql_value applyos "update user_settings set auto_submit_enabled = false" >/dev/null

  # The containers run as root, so the files are root's, private to it.
  sudo mkdir -p .data/uploads
  sudo find .data/uploads -mindepth 1 -delete
  sudo tar -xzf "$dir/uploads.tar.gz" -C .data/uploads --no-same-owner
  sudo chown -R root:root .data/uploads
  sudo chmod 700 .data/uploads

  docker compose --profile runtime up -d --force-recreate --wait web worker gateway ops
  trap - EXIT
  echo "Restored: users=$(psql_value applyos 'select count(*) from users') applications=$(psql_value applyos 'select count(*) from applications') uploaded_files=$(sudo find .data/uploads -type f | wc -l | tr -d '[:space:]')"
  echo "Automatic submission is off; turn it on again under Profile when you are ready."
}

main "$@"
exit
