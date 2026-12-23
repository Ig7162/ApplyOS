#!/usr/bin/env bash
# Run on the Mac: copies the server's latest backup to ~/ApplyOS-backups and keeps the newest 7 there.
#   bash scripts/server/pull-backup.sh [host] [user]      (default: applyos ubuntu)
# Works with the Mac's bash 3.2. The files hold personal data; they are written readable by you only.
set -euo pipefail

DEST="${APPLYOS_BACKUP_DEST:-$HOME/ApplyOS-backups}"
KEY="${APPLYOS_SSH_KEY:-$HOME/.ssh/oracle_applyos}"
REMOTE_DIR=applyos-backup-latest
KEEP=7
MAX_AGE_HOURS=36
TMP=""

die() {
  echo "ERROR: $*" >&2
  exit 1
}

# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  [ -z "$TMP" ] || rm -rf "$TMP"
}

# macOS date first, then GNU date.
epoch_of() {
  date -j -u -f %Y%m%dT%H%M%SZ "$1" +%s 2>/dev/null ||
    date -u -d "$(echo "$1" | sed -E 's/^(....)(..)(..)T(..)(..)(..)Z$/\1-\2-\3 \4:\5:\6/')" +%s
}

main() {
  local target="${2:-ubuntu}@${1:-applyos}"
  local opts=(-o BatchMode=yes -o ConnectTimeout=20)
  [ ! -f "$KEY" ] || opts+=(-i "$KEY")
  umask 077
  mkdir -p "$DEST"
  chmod 700 "$DEST"
  trap cleanup EXIT

  local stamp
  # shellcheck disable=SC2029 # REMOTE_DIR is a constant, expanded here on purpose
  stamp="$(ssh "${opts[@]}" "$target" "sed -n 's/^stamp=//p' $REMOTE_DIR/manifest")" ||
    die "cannot read the latest backup on $target (is Tailscale on? has a backup run?)"
  [[ "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || die "unexpected backup name on the server"

  if [ -d "$DEST/$stamp" ]; then
    echo "Already have $stamp in $DEST"
  else
    TMP="$(mktemp -d "$DEST/.partial.XXXXXX")"
    # shellcheck disable=SC2029
    ssh "${opts[@]}" "$target" "cd $REMOTE_DIR && tar -cf - db.dump uploads.tar.gz manifest SHA256SUMS" |
      tar -xf - -C "$TMP"
    (cd "$TMP" && shasum -a 256 -c SHA256SUMS >/dev/null) || die "checksum mismatch; run this again"
    grep -qx "stamp=$stamp" "$TMP/manifest" || die "the server's backup changed during the copy; run this again"
    chmod 600 "$TMP"/*
    mv "$TMP" "$DEST/$stamp"
    TMP=""
    echo "Copied $stamp to $DEST/$stamp"
  fi

  local name n=0
  while read -r name; do
    n=$((n + 1))
    [ "$n" -le "$KEEP" ] || rm -rf "${DEST:?}/$name"
  done < <(find "$DEST" -mindepth 1 -maxdepth 1 -type d | sed 's#.*/##' |
    { grep -E '^[0-9]{8}T[0-9]{6}Z$' || true; } | sort -r)

  local age=$((($(date -u +%s) - $(epoch_of "$stamp")) / 3600))
  [ "$age" -le "$MAX_AGE_HOURS" ] ||
    die "the newest server backup is $age hours old. Check: ssh $target 'journalctl -u applyos-backup -n 50'"
}

main "$@"
exit
