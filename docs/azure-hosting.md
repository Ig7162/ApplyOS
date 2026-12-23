# Run ApplyOS 24/7 on an Azure VM

One small VM runs the whole stack. You reach it privately through Tailscale, and it updates itself from the
`claude/updates` branch. Your Mac can be off.

Tested size: **Standard_B2pls_v2** (ARM64, 2 vCPU, 4 GB), **Ubuntu 24.04 Arm64**, user `ubuntu`, SSH key, inbound SSH
(22) only. On 4 GB the setup runs one application at a time (`MAX_RUNNERS=1`), adds 4 GB of swap and caps Postgres and
Redis. While a run waits for you, the next one stays queued until it is finished or parked (10 minutes idle by default).

## Before you start

- The server files must be committed and pushed to `claude/updates`, along with the code and migrations your Mac runs.
- Make a GitHub **fine-grained token**: this repository only, **Contents: Read-only**.
- Anyone who can push to `claude/updates` can run code on the server. Protect that branch.

## 1. Install (on your Mac, in the applyos folder)

```bash
git fetch origin && git checkout claude/updates && git pull
chmod 600 ~/.ssh/oracle_applyos
scp -i ~/.ssh/oracle_applyos .env ubuntu@SERVER_IP:applyos.env
scp -i ~/.ssh/oracle_applyos scripts/server/setup-server.sh ubuntu@SERVER_IP:
ssh -t -i ~/.ssh/oracle_applyos ubuntu@SERVER_IP 'bash setup-server.sh'
```

It detects Azure (or add `--provider azure`), asks for the GitHub token, then prints a Tailscale login link: open it and
approve the machine. The first run is slow on this size. It is safe to run again.

Then:

- Install Tailscale on your Mac (tailscale.com/download) and sign in with the same account.
- Tailscale admin console -> Machines -> `applyos` -> **Disable key expiry**.

## 2. Move your data, then stop the Mac stack

Stop your website (Ctrl+C) and any `pnpm worker:dev` first.

```bash
pnpm services:up
bash scripts/server/migrate-from-mac.sh applyos
```

The row counts printed for both sides should match. Open the address the setup printed
(`https://applyos.<your-tailnet>.ts.net`, or `http://...:3000` without HTTPS certificates) and sign in, then turn the Mac stack off (running both applies twice):

```bash
docker compose --profile runtime down
```

`EEO_ENCRYPTION_KEY` travels in `.env` and must stay the same. Keep a backup.

## 3. Close public SSH (optional)

Only after `ssh ubuntu@applyos` works:

```bash
ssh ubuntu@applyos
sudo sed -i 's/^ALLOW_SSH=1/ALLOW_SSH=0/' /etc/applyos-firewall.conf && sudo systemctl restart applyos-firewall
```

Then delete the SSH inbound rule in the portal (VM -> Networking). The network security group filters traffic before it
reaches the VM. If you ever get locked out, use the portal's **Run command** to set `ALLOW_SSH=1` again.

## Phone app (iPhone)

Follow [HTTPS and the phone app](oracle-hosting.md#https-and-the-phone-app): it is the same on Azure. Nothing needs to be
opened in the Azure portal; `tailscale serve` is reachable only from your tailnet.

## Cost

- B2pls_v2 is about **$25/month** of student credit running all the time. The OS disk and public IP cost a few dollars
  more, so check Cost analysis after a few days.
- To pause compute billing, **Stop** the VM in the portal so it shows **Stopped (deallocated)**. Shutting down from
  inside Ubuntu does not do that. The disk (and a static public IP) still bill. Nothing runs while it is stopped.
- Set a budget alert: Cost Management -> Budgets -> Add, a monthly amount with email alerts at 50% and 90%. An alert
  only emails you; it does not stop the VM.

## Firewall

On the VM, only Tailscale and SSH come in. Containers cannot reach Azure's metadata address (169.254.169.254), and can
use 168.63.129.16 for DNS only. The VM itself still reaches both, which the Azure agent needs.

Updates and troubleshooting are the same as in [oracle-hosting.md](oracle-hosting.md#good-to-know). Changes to
`scripts/server/firewall.sh` need `bash ~/applyos/scripts/server/setup-server.sh` again.
