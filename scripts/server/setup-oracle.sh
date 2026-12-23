#!/usr/bin/env bash
# Sets up ApplyOS on an Oracle Cloud Ampere A1 VM (Ubuntu 24.04, arm64). See docs/oracle-hosting.md.
# Run as the "ubuntu" user, with your Mac's .env copied to ~/applyos.env first:
#   bash ~/setup-oracle.sh
# Safe to run again. Everything is inside main() so a `git pull` cannot change it mid-run.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/Ig7162/applyos.git}"
BRANCH="claude/updates"
APP_DIR="${APP_DIR:-$HOME/applyos}"
ENV_SOURCE="${ENV_SOURCE:-$HOME/applyos.env}"
TS_HOSTNAME="${TS_HOSTNAME:-applyos}"

say() { printf '\n==> %s\n' "$*"; }
die() {
  echo "ERROR: $*" >&2
  exit 1
}

apt_get() {
  sudo env DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a apt-get -o Dpkg::Options::=--force-confold -o DPkg::Lock::Timeout=600 "$@"
}

# The "docker" group added by this run is not in this shell yet.
with_docker() { sg docker -c "$*"; }

# Same trick as src/ops/git.ts: the token is read from the environment, never put in arguments or the remote URL.
git_auth() {
  # shellcheck disable=SC2016 # expanded by git's shell, not here
  GIT_TERMINAL_PROMPT=0 git -c credential.helper= \
    -c 'credential.helper=!f() { echo username=x-access-token; echo "password=$GIT_UPDATE_TOKEN"; }; f' "$@"
}

install_packages() {
  say "System packages"
  apt_get update
  apt_get -y upgrade
  apt_get -y install ca-certificates curl git gnupg openssl unattended-upgrades

  say "Automatic security updates"
  printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' |
    sudo tee /etc/apt/apt.conf.d/20auto-upgrades >/dev/null
  sudo systemctl enable --now unattended-upgrades

  say "Docker Engine and compose (Docker's own repository)"
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck source=/dev/null
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" |
    sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  apt_get update
  apt_get -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  if [ ! -f /etc/docker/daemon.json ]; then
    echo '{"log-driver":"json-file","log-opts":{"max-size":"20m","max-file":"3"}}' | sudo tee /etc/docker/daemon.json >/dev/null
    sudo systemctl restart docker
  fi
  sudo systemctl enable --now docker
  sudo usermod -aG docker "$USER"

  say "Node 22"
  if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "22" ]; then
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
      sudo gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
    echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" |
      sudo tee /etc/apt/sources.list.d/nodesource.list >/dev/null
    apt_get update
    apt_get -y install nodejs
  fi
  sudo corepack enable
}

make_swap() {
  say "Swap"
  if [ -n "$(swapon --show --noheadings)" ]; then
    echo "swap already on"
    return
  fi
  [ -f /swapfile ] || sudo fallocate -l 4G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
}

setup_tailscale() {
  say "Tailscale"
  command -v tailscale >/dev/null || curl -fsSL https://tailscale.com/install.sh | sh
  if tailscale status >/dev/null 2>&1; then
    sudo tailscale set --ssh --accept-dns=false
  else
    echo "Open the login link printed below in your browser and approve this machine."
    # accept-dns=false: this server does not need to resolve tailnet names, and containers must keep working DNS.
    sudo tailscale up --ssh --accept-dns=false --hostname="$TS_HOSTNAME"
  fi
  # Lets Docker bind the Tailscale address at boot even if Tailscale is not up yet.
  echo 'net.ipv4.ip_nonlocal_bind = 1' | sudo tee /etc/sysctl.d/99-applyos.conf >/dev/null
  sudo sysctl -q -p /etc/sysctl.d/99-applyos.conf
}

fetch_repo() {
  say "Code (branch $BRANCH)"
  local env_file="$ENV_SOURCE"
  [ -f "$APP_DIR/.env" ] && [ ! -f "$ENV_SOURCE" ] && env_file="$APP_DIR/.env"
  [ -f "$env_file" ] || die "no .env found. From your Mac, in the applyos folder: scp .env ubuntu@<server-ip>:applyos.env"

  GIT_UPDATE_TOKEN="${GIT_UPDATE_TOKEN:-$(sed -n 's/^GIT_UPDATE_TOKEN=//p' "$env_file" | tail -n1 | tr -d "\"'\r")}"
  if [ -z "$GIT_UPDATE_TOKEN" ]; then
    echo "Paste a GitHub fine-grained token (this repository only, Contents: read-only). It is not shown."
    read -rs -p "Token: " GIT_UPDATE_TOKEN
    echo
  fi
  [ -n "$GIT_UPDATE_TOKEN" ] || die "a token is needed for the private repository"
  export GIT_UPDATE_TOKEN

  if [ ! -d "$APP_DIR/.git" ]; then
    git_auth clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
  else
    # The containers (and the auto-updater) run as root and leave root-owned files behind.
    sudo chown -R "$USER:$USER" "$APP_DIR"
    local before
    before="$(git -C "$APP_DIR" rev-parse HEAD)"
    [ "$(git -C "$APP_DIR" symbolic-ref --short HEAD)" = "$BRANCH" ] || die "$APP_DIR is not on $BRANCH"
    git_auth -C "$APP_DIR" pull --ff-only || echo "WARNING: could not pull; continuing with the code already here"
    # Tells the web container to rebuild, as an auto-update would.
    if [ "$(git -C "$APP_DIR" rev-parse HEAD)" != "$before" ]; then
      echo "git-$(git -C "$APP_DIR" rev-parse --short=7 HEAD)" | sudo tee "$APP_DIR/.build-id" >/dev/null
    fi
  fi
  [ -f "$APP_DIR/docker-compose.server.yml" ] || die "the $BRANCH branch has no server files yet; push them first"

  if [ -f "$ENV_SOURCE" ]; then
    install -m 600 "$ENV_SOURCE" "$APP_DIR/.env"
    rm -f "$ENV_SOURCE"
  fi
  bash "$APP_DIR/scripts/server/configure-env.sh"
  unset GIT_UPDATE_TOKEN
}

setup_firewall() {
  say "Firewall"
  local wan
  wan="$(ip -4 route show default | awk '{print $5; exit}')"
  if [ ! -f /etc/applyos-firewall.conf ]; then
    printf '# 0 closes public SSH (use Tailscale SSH instead).\nALLOW_SSH=1\nWAN_IF=%s\n' "$wan" |
      sudo tee /etc/applyos-firewall.conf >/dev/null
  fi
  # A root-owned copy: the checkout is updated automatically, and that must not change what runs as root at boot.
  sudo install -m 0755 "$APP_DIR/scripts/server/firewall.sh" /usr/local/sbin/applyos-firewall
  sudo tee /etc/systemd/system/applyos-firewall.service >/dev/null <<'UNIT'
[Unit]
Description=ApplyOS firewall
After=netfilter-persistent.service
Before=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/applyos-firewall

[Install]
WantedBy=multi-user.target
UNIT
  sudo systemctl daemon-reload
  sudo systemctl enable applyos-firewall.service
  sudo systemctl restart applyos-firewall.service
}

# The runner's Chromium keeps its sandbox. Start one container the way the worker does and check the browser answers.
check_runner() {
  local id ok=""
  id="$(with_docker "docker run -d --init --network none --read-only --tmpfs /tmp:rw,nosuid,nodev,size=512m --shm-size 1g \
    --cap-drop ALL --security-opt no-new-privileges --security-opt seccomp=docker/browser-runner/seccomp-chromium.json \
    -e RUNNER_SECRET=smoke-test -e CDP_GUARD_SECRET=smoke-test applyos-runner:dev")"
  for _ in $(seq 1 60); do
    if with_docker "docker exec $id curl -fsS -o /dev/null http://127.0.0.1:9223/healthz" 2>/dev/null; then
      ok=1
      break
    fi
    sleep 2
  done
  if [ -z "$ok" ]; then
    with_docker "docker logs --tail 30 $id" >&2 || true
  fi
  with_docker "docker rm -f $id" >/dev/null
  [ -n "$ok" ] || die "Chromium did not start in the runner image. If the log says 'No usable sandbox': \
echo 'kernel.apparmor_restrict_unprivileged_userns=0' | sudo tee /etc/sysctl.d/99-applyos-userns.conf && sudo sysctl --system, then run this again"
  echo "runner browser starts with its sandbox"
}

start_stack() {
  cd "$APP_DIR"
  say "Dependencies, database and images (the first run takes a while)"
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  pnpm install --frozen-lockfile
  with_docker "docker compose up -d --wait"
  pnpm db:migrate
  with_docker "pnpm runner:build"
  check_runner
  with_docker "pnpm runtime:up"
}

main() {
  [ "$(id -u)" -ne 0 ] || die "run as the ubuntu user, not root"
  sudo -v

  install_packages
  make_swap
  setup_tailscale
  fetch_repo
  setup_firewall
  start_stack

  say "Health check"
  local healthy=1
  with_docker "pnpm doctor" || healthy=""
  local url
  url="$(sed -n 's/^BETTER_AUTH_URL=//p' "$APP_DIR/.env")"
  # "pnpm doctor" does not know about the web service.
  if with_docker "docker compose --profile runtime exec -T web node -e \"fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))\""; then
    echo "PASS  website answers"
  else
    echo "FAIL  website: docker compose --profile runtime logs --tail 50 web"
    healthy=""
  fi

  cat <<SUMMARY

ApplyOS: $url   (open it from a device signed in to your Tailscale)
Status:  $([ -n "$healthy" ] && echo "all checks passed" || echo "some checks FAILED, see above")

Still to do:
  1. https://login.tailscale.com/admin/machines -> this machine -> "Disable key expiry" (or it drops off in ~180 days).
  2. From your Mac: bash scripts/server/migrate-from-mac.sh $TS_HOSTNAME
  3. Once "ssh ubuntu@$TS_HOSTNAME" works, close public SSH:
       sudo sed -i 's/^ALLOW_SSH=1/ALLOW_SSH=0/' /etc/applyos-firewall.conf && sudo systemctl restart applyos-firewall
     and delete the port 22 ingress rule in the Oracle console (VCN -> Security List). That list also controls what
     can reach this machine; nothing else needs to be opened there.
  Log out and back in before running docker yourself.
SUMMARY
  [ -n "$healthy" ]
}

main "$@"
exit
