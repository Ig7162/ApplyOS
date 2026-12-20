#!/usr/bin/env bash
# Checks the two network boundaries against the running stack. Start it first:
#   docker compose --profile runtime up -d --build
# Then:  bash scripts/ops/verify-egress.sh
# Needs Docker and internet access (it pulls a small curl image once). Exit code 0 means every check passed.
set -u

CURL_IMAGE="curlimages/curl:latest"
PASS=0
FAIL=0

# Runs curl inside a throwaway container attached to the given network. Prints the HTTP code, or the curl error.
probe() {
  local network="$1"; shift
  docker run --rm --network "$network" "$CURL_IMAGE" -sS -m 12 -o /dev/null -w '%{http_code}' "$@" 2>&1
}

check() { # check <description> <expected regex> <output>
  if printf '%s' "$3" | grep -Eq "$2"; then
    echo "PASS  $1"; PASS=$((PASS + 1))
  else
    echo "FAIL  $1"; echo "        got: $(printf '%s' "$3" | head -c 200)"; FAIL=$((FAIL + 1))
  fi
}

PROXY="http://egress-proxy:3128"

echo "== Runner network: the only way out is the egress proxy =="
check "no direct internet from the runner network" 'curl: \(|000' "$(probe applyos_runners https://example.com)"
check "a public site works through the proxy"       '^(200|30[0-9])$' "$(probe applyos_runners -x "$PROXY" https://example.com)"
check "cloud metadata address is refused (http)"    '403' "$(probe applyos_runners -x "$PROXY" http://169.254.169.254/latest/meta-data/)"
check "cloud metadata address is refused (https)"   '403' "$(probe applyos_runners -x "$PROXY" https://169.254.169.254/)"
check "private network is refused"                  '403' "$(probe applyos_runners -x "$PROXY" http://10.0.0.1/)"
check "the Docker host is refused"                  '403' "$(probe applyos_runners -x "$PROXY" http://host.docker.internal/)"
check "the Docker proxy is refused"                 '403' "$(probe applyos_runners -x "$PROXY" http://docker-proxy:2375/containers/json)"
check "non-web ports are refused"                   '403' "$(probe applyos_runners -x "$PROXY" http://example.com:8080/)"

echo "== Docker API: only container lifecycle is allowed =="
API="http://docker-proxy:2375"
check "listing containers works"                    '^200$' "$(probe applyos_dockerapi "$API/containers/json")"
check "listing images is refused"                   '403' "$(probe applyos_dockerapi "$API/images/json")"
check "reading volumes is refused"                  '403' "$(probe applyos_dockerapi "$API/volumes")"
check "creating a volume is refused"                '403' "$(probe applyos_dockerapi -X POST "$API/volumes/create")"
check "exec is refused"                             '403' "$(probe applyos_dockerapi -X POST "$API/exec/none/start")"
check "the Docker socket is not reachable from the runner network" 'curl: \(|000' "$(probe applyos_runners "$API/containers/json")"

echo
echo "passed: $PASS   failed: $FAIL"
[ "$FAIL" -eq 0 ]
