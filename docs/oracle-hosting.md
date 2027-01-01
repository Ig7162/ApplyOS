# Run ApplyOS 24/7 on Oracle Cloud (free)

The whole stack runs on one free Oracle VM. You reach it privately through Tailscale, and it updates itself from the
`claude/updates` branch. Your Mac can be off.

## Before you start

- These server files must be committed and pushed to `claude/updates`, and that branch must contain the code (and
  database migrations) you run on your Mac now, or newer.
- Make a GitHub **fine-grained token**: this repository only, **Contents: Read-only**.
- Anyone who can push to `claude/updates` can run code on the server. Protect that branch.

## 1. Create the VM

1. Sign up at oracle.com/cloud/free. Pick your **home region** carefully: free VMs only exist there.
2. On your Mac: `ssh-keygen -t ed25519` (press Enter for the defaults).
3. Compute -> Instances -> Create: image **Ubuntu 24.04**, shape **Ampere A1 Flex**, **2 OCPU / 12 GB**, a public
   IPv4 address, and paste `~/.ssh/id_ed25519.pub` as the SSH key.
4. "Out of host capacity"? Try another availability domain, or try again later.

## 2. Install (on your Mac, in the applyos folder)

```bash
git fetch origin && git checkout claude/updates && git pull
scp .env ubuntu@SERVER_IP:applyos.env
scp scripts/server/setup-server.sh ubuntu@SERVER_IP:
ssh -t ubuntu@SERVER_IP 'bash setup-server.sh'
```

It asks for the GitHub token, then prints a Tailscale login link: open it and approve the machine. The first run takes
a while. It ends with your address, `https://applyos.<your-tailnet>.ts.net` (see [HTTPS and the phone app](#https-and-the-phone-app);
`http://...:3000` if HTTPS certificates are still off). It is safe to run again.

Then:

- Install Tailscale on your Mac and phone (tailscale.com/download) and sign in with the same account.
- In the Tailscale admin console -> Machines -> `applyos` -> **Disable key expiry**.

## 3. Move your data (on your Mac)

```bash
pnpm services:up
bash scripts/server/migrate-from-mac.sh applyos
```

Stop your website (Ctrl+C) and any `pnpm worker:dev` first. The script stops the Mac's worker, copies the database,
resumes and `.env`, and prints row counts from both sides; they should match.

`EEO_ENCRYPTION_KEY` travels in `.env`. It must stay the same, or saved EEO answers are unreadable. Keep a backup.

## 4. Switch over

1. Open the address the setup printed and sign in. Use that full name, not an IP or a short name (sign-in will fail).
2. Turn the Mac stack off: `docker compose --profile runtime down`. Do not run both: they would apply twice.

## 5. Close public SSH (optional, once `ssh ubuntu@applyos` works)

```bash
ssh ubuntu@applyos
sudo sed -i 's/^ALLOW_SSH=1/ALLOW_SSH=0/' /etc/applyos-firewall.conf && sudo systemctl restart applyos-firewall
```

Also delete the port 22 ingress rule in Oracle (Networking -> VCN -> Security List). That list filters traffic before
it reaches the VM. Nothing else ever needs to be opened there.

## HTTPS and the phone app

The iPhone app (Add to Home Screen) and its push notifications need HTTPS. Once:

1. https://login.tailscale.com/admin/dns -> turn on **MagicDNS** and **HTTPS Certificates**. (The machine's full name
   then appears in public certificate logs; it is still reachable only from your tailnet.)
2. On the server: `cd ~/applyos && bash scripts/server/setup-push.sh`. It asks once for your email address (Apple wants a
   contact), makes the push keys if there are none, runs `tailscale serve` (:443 -> website, :8443 -> live view), switches
   `.env` to the `https://` address and restarts what reads it. The website rebuilds, so it is down for several minutes.
   Sign in again at the new address; the old `:3000` one no longer signs in. Safe to run again. Keep the keys: new ones
   mean turning notifications on again on each device.
3. On the iPhone (iOS 16.4 or later): connect the **Tailscale app** (the site and its live view are unreachable
   without it), open the `https://` address in **Safari**, tap **Share -> Add to Home Screen**, open ApplyOS from the
   Home Screen, sign in (it does not share Safari's sign-in), then Profile -> **Phone app** -> **Turn on notifications**
   and **Send test notification**.

Notifications go through Apple's push service, so they arrive even while Tailscale is off; opening one needs Tailscale.
They carry only company, role, counts and a path.

## TheirStack job search (optional)

Get an API key at theirstack.com, then on the server: `cd ~/applyos && bash scripts/server/setup-theirstack.sh`. Paste
the key at the prompt (it is not shown). Every job it returns costs one credit; ApplyOS stops at 10 a day (UTC) and
310 a month (`THEIRSTACK_DAILY_CAP` and `THEIRSTACK_MONTHLY_CAP` in `.env` change that). The newest jobs are bought
first. `--remove` turns it off.

## Good to know

- **Updates** arrive on their own (every 5 minutes, when no run is active or waiting for you). The website is down for a
  few minutes while it rebuilds. If `/system` says "needs manual restart", run on the server, in `~/applyos`:
  `pnpm install && pnpm runtime:up` (and `pnpm runner:build` if it says so).
- Changes to `docker-compose.server.yml` are not detected: run `pnpm runtime:up` after one. Changes to
  `scripts/server/firewall.sh` need `bash scripts/server/setup-server.sh` again.
- Without HTTPS certificates the address is plain `http` inside Tailscale's encrypted tunnel. Browsers then block the
  **copy** buttons, **notifications** and the phone app.
- **Outreach email** is not sent from the server until you set `SERVER_MAIL_SMTP_URL` and `MAIL_FROM_ADDRESS` in `.env`,
  then run `pnpm runtime:up`.
- Oracle may reclaim a free VM that stays idle for 7 days (CPU, network and memory all under 20%). Upgrading the account
  to Pay As You Go avoids that; set a budget alert if you do.
- There are no automatic database backups. Now and then, on the server:
  `docker compose exec -T postgres pg_dump -U applyos -d applyos -Fc > ~/applyos-backup.dump`, then copy it off.

## Troubleshooting (on the server, in `~/applyos`)

| Problem | Do this |
| --- | --- |
| Anything | `pnpm doctor` |
| Status lights and fix buttons | open `/system` on the site |
| Website not loading | `docker compose --profile runtime logs --tail 50 web` |
| Runs fail | `docker compose --profile runtime logs --tail 50 worker` |
| Not updating | `/system`, then `docker compose --profile runtime logs --tail 50 ops` (the checkout must be on `claude/updates` with no local edits) |
| Address unreachable | is Tailscale on, on your device? `tailscale status` |
| "permission denied" from docker | log out and back in |
