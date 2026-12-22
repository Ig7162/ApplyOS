#!/bin/bash
# Healthy only if squid answers AND can resolve and connect out: a CONNECT to a public host on 443 through itself must
# return 200 ("Connection established"). No data is sent through the tunnel. Allowed by the normal allowlist rules.
HOST="${HEALTHCHECK_HOST:-job-boards.greenhouse.io}"
exec 3<>/dev/tcp/127.0.0.1/3128 || exit 1
printf 'CONNECT %s:443 HTTP/1.1\r\nHost: %s:443\r\n\r\n' "$HOST" "$HOST" >&3
IFS= read -r -t 8 line <&3 || exit 1
case "$line" in
  "HTTP/1.1 200"*|"HTTP/1.0 200"*) exit 0 ;;
  *) exit 1 ;;
esac
