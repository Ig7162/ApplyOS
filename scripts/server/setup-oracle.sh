#!/usr/bin/env bash
# Kept for old instructions: the setup now lives in setup-server.sh, which must sit next to this file.
set -euo pipefail

main() {
  local script
  script="$(dirname "${BASH_SOURCE[0]}")/setup-server.sh"
  if [ ! -f "$script" ]; then
    echo "ERROR: $script not found. Copy scripts/server/setup-server.sh there and run it instead." >&2
    exit 1
  fi
  exec bash "$script" --provider oracle "$@"
}

main "$@"
