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

## Backups

Every night around 04:15 (server time, UTC on Azure by default) the server saves its database and uploaded files to
`/var/backups/applyos/<UTC time>/` (root only). It keeps the newest copy of each of the last 7 days and of the last 4
Sundays. `setup-server.sh` installs this; on a server that was set up earlier:

```bash
cd ~/applyos && git log -1 --oneline       # must include scripts/server/install-backup.sh
bash scripts/server/install-backup.sh
sudo systemctl start applyos-backup        # first backup now
journalctl -u applyos-backup -n 30         # log
cat /var/backups/applyos/last-status.json  # also checked by `pnpm doctor` (warns after 36 hours)
```

The job runs a root-owned copy of `backup.sh`, so run `install-backup.sh` again after that script changes.

**Keep your own copy of `.env`.** Backups never include it, because it holds your secrets. Without
`EEO_ENCRYPTION_KEY`, saved EEO answers and reports in a backup cannot be read. The `.env` on your Mac is that copy;
if you add or change a secret on the server, copy it there too.

### Copy backups to your Mac

A backup on the server's own disk is lost with the VM. On your Mac, in the applyos folder:

```bash
bash scripts/server/pull-backup.sh         # ssh host "applyos", key ~/.ssh/oracle_applyos
```

It copies the latest backup to `~/ApplyOS-backups/`, checks it, and keeps the newest 7. Run it often (at least weekly);
it fails if the server's newest backup is over 36 hours old. The server keeps a second copy of the latest backup in
`/home/ubuntu/applyos-backup-latest/` (readable by `ubuntu` only) so no sudo is needed. `ubuntu` can already control
Docker, so this gives that account nothing new.

### Optional: an rclone remote (off by default)

For a copy that does not depend on your Mac: `sudo apt-get install rclone`, `sudo rclone config` (use a `crypt` remote,
since backups hold personal data), then set `RCLONE_REMOTE=yourremote:applyos` in `/etc/applyos-backup.conf`. The
credentials stay in root's rclone config, never in the repository. Old copies on the remote are not pruned.

### Restore

```bash
sudo ls /var/backups/applyos
cd ~/applyos && bash scripts/server/restore-backup.sh /var/backups/applyos/<time>
```

It checks the checksums, asks you to type `yes`, saves what is there now as `pre-restore-<time>/` (kept 14 days),
replaces the database and uploads, runs migrations and restarts the app. If it stops half way, run it again.
Applications submitted after the backup are forgotten, so it switches automatic submission off.

After losing the VM: set up a new one (step 1), then copy a backup up and restore it:

```bash
scp -r -i ~/.ssh/oracle_applyos ~/ApplyOS-backups/<time> ubuntu@applyos:restore-me
ssh -t -i ~/.ssh/oracle_applyos ubuntu@applyos 'cd applyos && bash scripts/server/restore-backup.sh ~/restore-me'
```

**Test a restore** once after setting this up, and every few months: restore the latest backup on the server when
nothing is running, then sign in and open an application and your resume. A backup you have never restored is not
proven. Deleted data (for example old screenshots) stays in backups until they are pruned.

## Password reset emails (optional)

"Forgot password?" sends its link through your own Gmail. Until this is set, the page says reset isn't set up.

1. Turn on 2-Step Verification for the Google account.
2. Open <https://myaccount.google.com/apppasswords>, make an app password named "ApplyOS" and copy the 16 letters. Work or
   school accounts and accounts with Advanced Protection may not offer it.
3. On the server, in `~/applyos`, add two lines to `.env`:

   ```bash
   RESET_MAIL_GMAIL_ADDRESS=you@gmail.com
   RESET_MAIL_APP_PASSWORD=abcdefghijklmnop
   ```

4. Restart the website. It rebuilds, so it is down for a few minutes:
   `docker compose --profile runtime restart web`
5. Ask for a reset with your own account to check it. If nothing comes: `docker compose --profile runtime logs --tail 50 web`
   and look for `reset mail` (`EAUTH` = Google refused the address or the app password).

Changing your Google password cancels app passwords: make a new one then. These settings send reset links only; outreach
mail stays off unless you set its own (`SERVER_MAIL_SMTP_URL`). Copy the two lines to the `.env` on your Mac.

## Phone app (iPhone)

Follow [HTTPS and the phone app](oracle-hosting.md#https-and-the-phone-app): it is the same on Azure. Nothing needs to be
opened in the Azure portal; `tailscale serve` is reachable only from your tailnet.

## TheirStack job search (optional)

Same as on Oracle: [TheirStack job search](oracle-hosting.md#theirstack-job-search-optional).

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
