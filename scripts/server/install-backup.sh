#!/usr/bin/env bash
# Installs (or updates) the nightly backup on the server. Run as the ubuntu user; safe to run again.
# setup-server.sh calls it. Run it again after backup.sh changes: what runs as root is a copy, not the checkout.
set -euo pipefail

die() {
  echo "ERROR: $*" >&2
  exit 1
}

main() {
  [ "$(id -u)" -ne 0 ] || die "run as the ubuntu user, not root"
  local app_dir user
  app_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  user="$(id -un)"

  sudo install -m 0755 "$app_dir/scripts/server/backup.sh" /usr/local/sbin/applyos-backup

  # Written once, so your edits (such as RCLONE_REMOTE) stay.
  if [ ! -f /etc/applyos-backup.conf ]; then
    {
      echo "# Read by /usr/local/sbin/applyos-backup (as root)."
      printf 'APP_DIR=%q\n' "$app_dir"
      echo "# A copy of the latest backup, readable by this user, for scripts/server/pull-backup.sh. Empty = none."
      printf 'EXPORT_USER=%q\n' "$user"
      printf 'EXPORT_DIR=%q\n' "$HOME/applyos-backup-latest"
      echo "# Optional off-server copy with rclone, e.g. RCLONE_REMOTE=mycrypt:applyos  (docs/azure-hosting.md)."
      echo "RCLONE_REMOTE="
    } | sudo tee /etc/applyos-backup.conf >/dev/null
    sudo chmod 644 /etc/applyos-backup.conf
  fi

  sudo tee /etc/systemd/system/applyos-backup.service >/dev/null <<'UNIT'
[Unit]
Description=ApplyOS backup
Wants=docker.service
After=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/applyos-backup
SyslogIdentifier=applyos-backup
Nice=19
IOSchedulingClass=idle
TimeoutStartSec=2h
UNIT
  sudo tee /etc/systemd/system/applyos-backup.timer >/dev/null <<'UNIT'
[Unit]
Description=Nightly ApplyOS backup

[Timer]
OnCalendar=*-*-* 04:15:00
RandomizedDelaySec=15m
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  sudo systemctl daemon-reload
  sudo systemctl enable --now applyos-backup.timer
  echo "Nightly backup installed. Run one now: sudo systemctl start applyos-backup"
}

main "$@"
exit
