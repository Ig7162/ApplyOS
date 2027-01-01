#!/usr/bin/env bash
# Writes the server-specific settings into .env and leaves every secret already there alone. Safe to run again.
# Used by setup-server.sh and restore-on-server.sh. Never prints values from .env. setup-push.sh and
# setup-theirstack.sh also source it for its helpers.
set -euo pipefail

die() {
  echo "ERROR: $*" >&2
  exit 1
}

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="$ROOT/.env"

# Same threshold as setup-server.sh and web-run.sh (5 GB in kB).
small_ram() { [ "$(awk '/^MemTotal:/ {print $2}' "${MEMINFO:-/proc/meminfo}")" -le 5242880 ]; }

# Limits read by docker-compose.server.yml. Bigger machines get none; rerunning after a resize updates them.
set_memory_env() {
  local key
  if small_ram; then
    set_env MAX_RUNNERS 1
    set_env MAX_ACTIVE_RUNS 1
    set_env PG_SHARED_BUFFERS 256MB
    set_env PG_MEM_LIMIT 768m
    set_env REDIS_MAXMEMORY 256mb
    set_env REDIS_MEM_LIMIT 384m
    echo "Small machine: one runner at a time, Postgres and Redis memory capped"
  else
    set_env MAX_RUNNERS 2
    set_env MAX_ACTIVE_RUNS 1
    for key in PG_SHARED_BUFFERS PG_MEM_LIMIT REDIS_MAXMEMORY REDIS_MEM_LIMIT; do unset_env "$key"; done
  fi
}

has_key() { grep -Eq "^[[:space:]]*(export[[:space:]]+)?$1=.+" "$ENV_FILE"; }

unset_env() {
  local tmp
  tmp="$(mktemp "$ENV_FILE.XXXXXX")"
  grep -Ev "^[[:space:]]*(export[[:space:]]+)?$1=" "$ENV_FILE" >"$tmp" || [ $? -eq 1 ]
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

set_env() {
  unset_env "$1"
  printf '%s=%s\n' "$1" "$2" >>"$ENV_FILE"
}

# Web Push and service workers need https. tailscale serve ends TLS with the tailnet's certificate and forwards to
# localhost, reachable only from the tailnet. Fails (and the site stays on http) when HTTPS certificates are off.
setup_https() {
  local certs
  certs="$(tailscale status --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(String((JSON.parse(s).CertDomains||[]).length)))')"
  [ "$certs" != "0" ] || return 1
  timeout 60 sudo tailscale serve --bg --https=443 http://127.0.0.1:3000 >/dev/null &&
    timeout 60 sudo tailscale serve --bg --https=8443 http://127.0.0.1:8081 >/dev/null
}

main() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE is missing"
  chmod 600 "$ENV_FILE"
  # A file without a final newline would glue the next line onto the last value.
  [ -z "$(tail -c1 "$ENV_FILE")" ] || echo >>"$ENV_FILE"

  local key ip name
  for key in RUNNER_SECRET_KEY BETTER_AUTH_SECRET; do
    has_key "$key" || die ".env has no $key (copy the .env from your Mac)"
    if grep -Eq "^$key=[\"']?dev-only-change-me" "$ENV_FILE"; then
      echo "WARNING: $key is still the example value; replace it with: openssl rand -hex 32"
    fi
  done
  has_key EEO_ENCRYPTION_KEY || echo "WARNING: no EEO_ENCRYPTION_KEY in .env; saved EEO answers cannot be read"
  has_key VAULT_ENCRYPTION_KEY || echo "NOTE: no VAULT_ENCRYPTION_KEY in .env; Workday accounts and the verification inbox are off (openssl rand -hex 32)"

  ip="$(tailscale ip -4 | head -n1)"
  [ -n "$ip" ] || die "no Tailscale address; run: sudo tailscale up --ssh"
  name="$(tailscale status --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write((JSON.parse(s).Self.DNSName||"").replace(/\.$/,"")))')"
  [ -n "$name" ] || die "this machine has no MagicDNS name; turn on MagicDNS at https://login.tailscale.com/admin/dns"

  # Would point the host's own docker CLI at a proxy that only exists inside compose.
  unset_env DOCKER_HOST
  unset_env RUNNER_PROXY_BYPASS

  set_env COMPOSE_PROJECT_NAME applyos
  set_env COMPOSE_FILE docker-compose.yml:docker-compose.server.yml
  set_env NODE_ENV production
  set_env RUNNER_CHROMIUM_NO_SANDBOX false
  set_memory_env
  # For commands run on the server itself (migrations); containers get their own values from compose.
  set_env DATABASE_URL postgres://applyos:applyos@localhost:5432/applyos
  set_env REDIS_URL redis://localhost:6379
  set_env STORAGE_DIR .data/uploads
  set_env TAILSCALE_IP "$ip"
  local site gateway
  if setup_https; then
    site="https://$name"
    gateway="wss://$name:8443"
  else
    site="http://$name:3000"
    gateway="ws://$name:8081"
    echo "WARNING: no HTTPS, so the phone app and its notifications will not work. Turn on MagicDNS and HTTPS"
    echo "         Certificates at https://login.tailscale.com/admin/dns and run this again."
  fi
  set_env BETTER_AUTH_URL "$site"
  set_env GATEWAY_ALLOWED_ORIGINS "$site"
  set_env GATEWAY_PUBLIC_URL "$gateway"
  set_env GATEWAY_REQUIRE_SESSION true
  # Off by default when NODE_ENV=production.
  set_env AUTO_UPDATE_ENABLED true
  if [ -n "${GIT_UPDATE_TOKEN:-}" ]; then set_env GIT_UPDATE_TOKEN "$GIT_UPDATE_TOKEN"; fi
  echo "Server settings written to .env (URL: $site)"
}

# Sourced for its helpers = run nothing.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
