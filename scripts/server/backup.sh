#!/usr/bin/env bash
# Backs up the server's database and uploaded files to /var/backups/applyos/<UTC time>/. Runs as root.
# The nightly systemd unit runs a root-owned copy (scripts/server/install-backup.sh), so an auto-update cannot change
# what runs as root. Never reads or copies .env. See docs/azure-hosting.md, "Backups".
#   sudo applyos-backup                  a normal backup: prune, export for pull-backup.sh, rclone if configured
#   sudo applyos-backup --pre-restore    used by restore-backup.sh: a safety copy, nothing else
set -euo pipefail

CONF="${BACKUP_CONF:-/etc/applyos-backup.conf}"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/applyos}"
LOCK_FILE="${LOCK_FILE:-/run/applyos-backup.lock}"
STATUS_FILE="$BACKUP_ROOT/last-status.json"
PROJECT=applyos
KEEP_DAILY=7
KEEP_WEEKLY=4
KEEP_PRE_RESTORE_DAYS=14

KIND=daily
CODE=SETUP
WORK=""
EXPORT_TMP=""
DONE=""

die() {
  echo "ERROR ($CODE): $*" >&2
  exit 1
}

now_iso() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# write_status <true|false> <error code or empty> <bytes>. No secrets or personal data: `pnpm doctor` reads it.
write_status() {
  [ "$KIND" = daily ] || return 0
  local ok="$1" code="$2" size="$3" time last=""
  time="$(now_iso)"
  if [ "$ok" = true ]; then
    last="$time"
  elif [ -f "$STATUS_FILE" ]; then
    last="$(sed -n 's/.*"lastSuccess":"\([^"]*\)".*/\1/p' "$STATUS_FILE")"
  fi
  printf '{"time":"%s","ok":%s,"code":"%s","size":%s,"lastSuccess":"%s"}\n' "$time" "$ok" "$code" "$size" "$last" \
    >"$STATUS_FILE.tmp"
  chmod 644 "$STATUS_FILE.tmp"
  mv "$STATUS_FILE.tmp" "$STATUS_FILE"
}

# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  local rc=$?
  [ -z "$WORK" ] || rm -rf "$WORK"
  [ -z "$EXPORT_TMP" ] || rm -rf "$EXPORT_TMP"
  if [ "$rc" -ne 0 ] && [ -z "$DONE" ]; then
    echo "BACKUP FAILED ($CODE)" >&2
    write_status false "$CODE" 0 || true
  fi
}

find_app_dir() {
  if [ -z "${APP_DIR:-}" ]; then
    APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." 2>/dev/null && pwd)"
  fi
  [ -f "$APP_DIR/docker-compose.yml" ] || die "no ApplyOS checkout at '$APP_DIR' (set APP_DIR in $CONF)"
}

# Found by label, so no compose file from the (auto-updated) checkout is read as root.
postgres_container() {
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" \
    --filter label=com.docker.compose.service=postgres | head -n1
}

count_rows() {
  docker exec "$1" psql -U applyos -d applyos -v ON_ERROR_STOP=1 -tAc "select count(*) from $2" | tr -d '[:space:]'
}

# Keeps the newest copy of each of the last 7 days that have one, and of the last 4 Sundays (UTC dates).
prune() {
  local name day last_day="" days=0 sundays=0 keep
  while read -r name; do
    day="${name%%T*}"
    keep=""
    if [ "$day" != "$last_day" ]; then
      last_day="$day"
      if [ "$days" -lt "$KEEP_DAILY" ]; then
        keep=1
        days=$((days + 1))
      fi
      if [ "$(date -u -d "$day" +%u)" = 7 ] && [ "$sundays" -lt "$KEEP_WEEKLY" ]; then
        keep=1
        sundays=$((sundays + 1))
      fi
    fi
    if [ -z "$keep" ]; then
      rm -rf "${BACKUP_ROOT:?}/$name"
      echo "pruned $name"
    fi
  done < <(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' |
    { grep -E '^[0-9]{8}T[0-9]{6}Z$' || true; } | sort -r)
  find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name 'pre-restore-*' -mtime "+$KEEP_PRE_RESTORE_DAYS" \
    -exec rm -rf {} +
}

# A copy of the latest backup that the SSH user can read without sudo (scripts/server/pull-backup.sh).
export_latest() {
  [ -n "${EXPORT_USER:-}" ] && [ -n "${EXPORT_DIR:-}" ] || return 0
  EXPORT_TMP="$(mktemp -d "$(dirname "$EXPORT_DIR")/.applyos-export.XXXXXX")"
  cp "$1/db.dump" "$1/uploads.tar.gz" "$1/manifest" "$1/SHA256SUMS" "$EXPORT_TMP/"
  chmod 600 "$EXPORT_TMP"/*
  chown -R "$EXPORT_USER:" "$EXPORT_TMP"
  rm -rf "$EXPORT_DIR"
  mv -T "$EXPORT_TMP" "$EXPORT_DIR"
  EXPORT_TMP=""
}

main() {
  case "${1:-}" in
    "") ;;
    --pre-restore) KIND=pre-restore ;;
    *) die "usage: $0 [--pre-restore]" ;;
  esac
  [ "$(id -u)" -eq 0 ] || die "run as root: sudo systemctl start applyos-backup"
  umask 077

  # restore-backup.sh already holds the lock when it calls this.
  if [ -z "${APPLYOS_BACKUP_LOCKED:-}" ]; then
    exec 9>>"$LOCK_FILE"
    chmod 644 "$LOCK_FILE"
    if ! flock -n 9; then
      echo "another backup or restore is running; skipping"
      exit 0
    fi
  fi

  mkdir -p "$BACKUP_ROOT"
  # Others may pass through to last-status.json but cannot list the directory; the backups themselves are 700/600.
  chmod 711 "$BACKUP_ROOT"
  trap cleanup EXIT
  trap 'exit 1' INT TERM

  # Root-owned settings: APP_DIR, EXPORT_USER, EXPORT_DIR, RCLONE_REMOTE.
  # shellcheck source=/dev/null
  if [ -f "$CONF" ]; then . "$CONF"; fi
  find_app_dir

  # Leftovers of a run that was killed; the lock means nothing else is writing them.
  find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name '.partial-*' -exec rm -rf {} +

  CODE=NO_POSTGRES
  local pg
  pg="$(postgres_container)"
  [ -n "$pg" ] || die "the postgres container is not running"

  local stamp name final
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  name="$stamp"
  [ "$KIND" = daily ] || name="pre-restore-$stamp"
  final="$BACKUP_ROOT/$name"
  CODE=ALREADY_EXISTS
  [ ! -e "$final" ] || die "$final already exists; try again in a second"
  CODE=WRITE_FAILED
  WORK="$(mktemp -d "$BACKUP_ROOT/.partial-XXXXXX")"

  CODE=DUMP_FAILED
  docker exec "$pg" pg_dump -U applyos -d applyos -Fc >"$WORK/db.dump"
  docker exec -i "$pg" pg_restore --list <"$WORK/db.dump" >/dev/null || die "the dump cannot be read back"

  CODE=UPLOADS_FAILED
  local uploads="$APP_DIR/.data/uploads" files=0 rc=0
  if [ -d "$uploads" ]; then
    # Exit 1 means a file changed while it was read; 2 and above is a real failure.
    tar -czf "$WORK/uploads.tar.gz" -C "$uploads" . || rc=$?
    [ "$rc" -le 1 ] || die "tar failed with exit code $rc"
    files="$(find "$uploads" -type f | wc -l | tr -d '[:space:]')"
  else
    echo "no $uploads yet; storing an empty archive"
    tar -czf "$WORK/uploads.tar.gz" -T /dev/null
  fi
  gzip -t "$WORK/uploads.tar.gz"

  CODE=COUNT_FAILED
  local users applications
  # A pre-restore copy of a half-restored database (no tables yet) must still be possible.
  users="$(count_rows "$pg" users)" || [ "$KIND" = pre-restore ] || die "cannot count users"
  applications="$(count_rows "$pg" applications)" || [ "$KIND" = pre-restore ] || die "cannot count applications"

  CODE=WRITE_FAILED
  local db_bytes up_bytes
  db_bytes="$(stat -c %s "$WORK/db.dump")"
  up_bytes="$(stat -c %s "$WORK/uploads.tar.gz")"
  cat >"$WORK/manifest" <<MANIFEST
stamp=$stamp
kind=$KIND
db_bytes=$db_bytes
uploads_bytes=$up_bytes
uploaded_files=$files
users=$users
applications=$applications
MANIFEST
  (cd "$WORK" && sha256sum db.dump uploads.tar.gz manifest >SHA256SUMS)
  chmod 700 "$WORK"
  chmod 600 "$WORK"/*
  mv -T "$WORK" "$final"
  WORK=""
  echo "backup saved to $final (db $db_bytes bytes, uploads $up_bytes bytes, users $users, applications $applications)"
  [ "$KIND" = daily ] || return 0

  # From here on the local backup is good; a failure below is reported with ok=true and a code.
  DONE=1
  local size=$((db_bytes + up_bytes)) problem="" rc_prune rc_export
  write_status true "" "$size"
  # Subshells outside any condition, where errexit still works, so one failed step does not skip the next.
  set +e
  (set -e; prune)
  rc_prune=$?
  (
    set -e
    trap '[ -z "$EXPORT_TMP" ] || rm -rf "$EXPORT_TMP"' EXIT
    export_latest "$final"
  )
  rc_export=$?
  set -e
  [ "$rc_prune" -eq 0 ] || problem=PRUNE_FAILED
  [ "$rc_export" -eq 0 ] || problem=EXPORT_FAILED
  if [ -n "${RCLONE_REMOTE:-}" ]; then
    if command -v rclone >/dev/null && rclone copy "$final" "${RCLONE_REMOTE%/}/$stamp"; then
      echo "copied to the rclone remote"
    else
      problem=REMOTE_FAILED
    fi
  fi
  if [ -n "$problem" ]; then
    write_status true "$problem" "$size"
    CODE="$problem"
    die "the backup is saved, but a later step failed"
  fi
}

main "$@"
exit
