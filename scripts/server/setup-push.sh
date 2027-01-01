#!/usr/bin/env bash
# Turns on phone notifications on the server: push keys, HTTPS through tailscale serve, and a restart of what reads them.
#   cd ~/applyos && bash scripts/server/setup-push.sh
# Safe to run again: existing keys are kept (new ones would sign every phone out of notifications) and nothing is
# restarted unless a setting changed. Never prints a value from .env. Nothing here runs unless you run it.
set -euo pipefail

# shellcheck source=scripts/server/configure-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/configure-env.sh"

MARKER="$ROOT/.env.push-applied"
ADMIN_DNS="https://login.tailscale.com/admin/dns"

# The last value of a key, for checking only. Stays inside this shell.
value_of() { sed -n "s/^[[:space:]]*$1=//p" "$ENV_FILE" | tail -n1 | tr -d "\"'\r"; }

valid_keys() {
  local public private
  public="$(value_of VAPID_PUBLIC_KEY)"
  private="$(value_of VAPID_PRIVATE_KEY)"
  [[ "$public" =~ ^[A-Za-z0-9_-]{87}$ && "$private" =~ ^[A-Za-z0-9_-]{43}$ ]]
}

valid_subject() {
  [[ "$1" =~ ^mailto:[^[:space:]\<\>@]+@[^[:space:]\<\>@]+\.[^[:space:]\<\>@]+$ && "$1" != *@example.* ]]
}

# node writes the pair straight into the file, so the private key is never printed or passed as an argument.
make_keys() {
  unset_env VAPID_PUBLIC_KEY
  unset_env VAPID_PRIVATE_KEY
  # shellcheck disable=SC2016 # JavaScript, not shell
  node -e '
    const ecdh = require("node:crypto").createECDH("prime256v1");
    ecdh.generateKeys();
    const key = ecdh.getPrivateKey();
    const priv = Buffer.alloc(32);
    key.copy(priv, 32 - key.length);
    require("node:fs").appendFileSync(process.argv[1],
      `VAPID_PUBLIC_KEY=${ecdh.getPublicKey().toString("base64url")}\nVAPID_PRIVATE_KEY=${priv.toString("base64url")}\n`);
  ' "$ENV_FILE"
  echo "New push keys written to .env"
}

setup_push() {
  [ "$(id -u)" -ne 0 ] || [ -n "${APPLYOS_ALLOW_ROOT:-}" ] || die "run as the ubuntu user, without sudo"
  cd "$ROOT"
  [ -f "$ENV_FILE" ] || die "no .env here; run setup-server.sh first"
  [ -n "$(value_of TAILSCALE_IP)" ] && [[ "$(value_of COMPOSE_FILE)" == *docker-compose.server.yml* ]] ||
    die "this is not a configured server; run setup-server.sh first"
  local tool
  for tool in tailscale node docker; do
    command -v "$tool" >/dev/null || die "$tool is missing; run setup-server.sh first"
  done

  # Checked before anything is written: without certificates there is no https, and push cannot work.
  local certs
  certs="$(tailscale status --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String((JSON.parse(s).CertDomains||[]).length)))')"
  [ "$certs" != "0" ] || die "your tailnet has no HTTPS certificates yet. Open $ADMIN_DNS, turn on MagicDNS and HTTPS Certificates, then run this again. Nothing was changed."

  local subject email=""
  subject="$(value_of VAPID_SUBJECT)"
  if ! valid_subject "$subject"; then
    echo "Push services want a contact address. It is sent to Apple with your notifications."
    read -r -p "Your email address: " email || true
    subject="mailto:$email"
    valid_subject "$subject" || die "that is not a usable email address. Nothing was changed."
  fi

  [ -z "$(tail -c1 "$ENV_FILE")" ] || echo >>"$ENV_FILE"
  if valid_keys; then echo "Push keys already there; keeping them"; else make_keys; fi
  if [ -n "$email" ]; then set_env VAPID_SUBJECT "$subject"; fi
  chmod 600 "$ENV_FILE"

  bash "$ROOT/scripts/server/configure-env.sh"
  [[ "$(value_of BETTER_AUTH_URL)" == https://* ]] ||
    die "HTTPS did not come up. Run this to see why (it may print a link to approve), then run the script again: sudo tailscale serve --bg --https=443 http://127.0.0.1:3000"

  # Values already in this shell would win over .env inside compose.
  unset VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT BETTER_AUTH_URL GATEWAY_ALLOWED_ORIGINS GATEWAY_PUBLIC_URL
  local now
  now="$(sort "$ENV_FILE" | sha256sum)"
  if [ "$now" != "$(cat "$MARKER" 2>/dev/null || true)" ]; then
    echo "Restarting the website, worker and live view. The website rebuilds, so this takes several minutes."
    docker compose --profile runtime up -d --no-deps --force-recreate web worker gateway
    docker compose --profile runtime up -d --no-deps --wait web worker gateway
    echo "$now" >"$MARKER"
  else
    echo "Nothing changed since the last run; making sure everything is up"
    docker compose --profile runtime up -d --no-deps web worker gateway
  fi

  cat <<SUMMARY

Done. ApplyOS is now at $(value_of BETTER_AUTH_URL) (the old :3000 address no longer signs in).
On the iPhone (iOS 16.4 or later):
  1. Open the Tailscale app and connect.
  2. Open the address above in Safari and tap Share, then Add to Home Screen.
  3. Open ApplyOS from the Home Screen and sign in.
  4. Profile, then Phone app: Turn on notifications, then Send test notification.
SUMMARY
}

setup_push "$@"
