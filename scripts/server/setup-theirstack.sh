#!/usr/bin/env bash
# Saves the TheirStack API key in the server's .env and restarts the worker.
#   cd ~/applyos && bash scripts/server/setup-theirstack.sh            (asks for the key; it is not shown)
#   cd ~/applyos && bash scripts/server/setup-theirstack.sh --remove   (turns TheirStack off)
# The key is read at a hidden prompt: it is never printed, never a command argument and never in shell history.
set -euo pipefail
set +x

# shellcheck source=scripts/server/configure-env.sh
source "$(dirname "${BASH_SOURCE[0]}")/configure-env.sh"

setup_theirstack() {
  local remove="" key=""
  case "${1:-}" in
    "") ;;
    --remove) remove=1 ;;
    *) die "the only option is --remove (never put the key on the command line)" ;;
  esac
  [ "$(id -u)" -ne 0 ] || [ -n "${APPLYOS_ALLOW_ROOT:-}" ] || die "run as the ubuntu user, without sudo"
  cd "$ROOT"
  [ -f "$ENV_FILE" ] || die "no .env here; run setup-server.sh first"
  command -v docker >/dev/null || die "docker is missing; run setup-server.sh first"

  if [ -z "$remove" ]; then
    # Without a terminal the key would be echoed by the computer it is typed on.
    [ -t 0 ] || [ -n "${APPLYOS_ALLOW_PIPE:-}" ] || die "run this in a terminal on the server (with ssh, use ssh -t)"
    IFS=$' \t\r' read -r -s -p "TheirStack API key (not shown): " key || true
    echo
    [[ "$key" =~ ^[A-Za-z0-9._~+/=-]{16,4096}$ ]] || die "that does not look like an API key. Nothing was changed."
  fi

  [ -z "$(tail -c1 "$ENV_FILE")" ] || echo >>"$ENV_FILE"
  chmod 600 "$ENV_FILE"
  if [ -n "$remove" ]; then
    unset_env THEIRSTACK_API_KEY
    echo "TheirStack key removed"
  else
    # set_env uses the shell's own printf, so the key is in no process list.
    set_env THEIRSTACK_API_KEY "$key"
    chmod 600 "$ENV_FILE"
    echo "Key saved in .env"
  fi
  key=""

  unset THEIRSTACK_API_KEY
  echo "Restarting the worker (a run in progress is saved first)"
  docker compose --profile runtime up -d --no-deps --wait worker
  echo "Done. Jobs, then Search settings, shows whether TheirStack is on and the credits used this month."
}

setup_theirstack "$@"
