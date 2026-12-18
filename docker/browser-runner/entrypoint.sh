#!/usr/bin/env bash
# Fail-fast process supervision: if any child dies, the container exits.
set -euo pipefail

: "${RUNNER_SECRET:?RUNNER_SECRET is required}"
: "${CDP_GUARD_SECRET:?CDP_GUARD_SECRET is required}"
: "${RUNNER_MAX_SECONDS:=3600}"

mkdir -p /tmp/home /tmp/profile /tmp/.X11-unix

# websockify token file: <token>: <host>:<port>. Only the per-runner secret opens the VNC bridge.
umask 077
printf '%s: 127.0.0.1:5900\n' "$RUNNER_SECRET" > /tmp/vnc-tokens
umask 022

Xvfb :99 -screen 0 1280x800x24 -nolisten tcp &
for _ in $(seq 1 50); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.1; done
[ -S /tmp/.X11-unix/X99 ] || { echo "Xvfb did not start" >&2; exit 1; }

# NOT -viewonly: view-only is enforced in the gateway. -localhost + token-gated websockify in front.
x11vnc -display :99 -localhost -rfbport 5900 -forever -shared -nopw -noipv6 -xkb -quiet &

websockify --token-plugin TokenFile --token-source /tmp/vnc-tokens 0.0.0.0:6080 &

CDP_GUARD_SECRET="$CDP_GUARD_SECRET" node /opt/cdp-guard.mjs &

# Keep secrets out of Chromium's environment.
unset RUNNER_SECRET CDP_GUARD_SECRET

CHROMIUM="$(find /ms-playwright -maxdepth 4 -type f -name chrome -path '*chrome-linux*' | head -n1)"
[ -n "$CHROMIUM" ] || { echo "Chromium binary not found" >&2; exit 1; }

EXTRA_FLAGS=()
if [ "${RUNNER_CHROMIUM_NO_SANDBOX:-false}" = "true" ]; then
  echo "WARNING: Chromium sandbox disabled (dev only)" >&2
  EXTRA_FLAGS+=(--no-sandbox)
fi

DISPLAY=:99 "$CHROMIUM" \
  --remote-debugging-port=9222 \
  --user-data-dir=/tmp/profile \
  --no-first-run --no-default-browser-check --password-store=basic \
  --window-position=0,0 --window-size=1280,800 --start-maximized \
  "${EXTRA_FLAGS[@]}" about:blank &

# Hard backstop on lifetime.
( sleep "$RUNNER_MAX_SECONDS"; echo "max lifetime reached" >&2; kill -TERM 1 ) &

wait -n
echo "a runner process exited; shutting down" >&2
exit 1
