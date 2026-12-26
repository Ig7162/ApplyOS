// `pnpm doctor`: checks the local stack from the host and prints PASS/FAIL with the one command that fixes each failure.
import { execFile } from "node:child_process";
import dns from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import { promisify } from "node:util";
import { diagnoseNetwork, parseComposePs, serviceStatus } from "../../src/lib/doctor";
import { BACKUP_STATUS_FILE, checkBackupStatus } from "../../src/ops/backup-status";

const run = promisify(execFile);
const SITE = "job-boards.greenhouse.io";
const SERVICES = ["postgres", "redis", "docker-proxy", "egress-proxy", "worker", "gateway", "ops-docker-proxy", "ops"] as const;
const COMPOSE = ["compose", "--profile", "runtime"];

let failures = 0;
const pass = (m: string) => console.log(`PASS  ${m}`);
const warn = (m: string) => console.log(`WARN  ${m}`);
function fail(m: string, fix: string | null) {
  failures += 1;
  console.log(`FAIL  ${m}`);
  if (fix) console.log(`      fix: ${fix}`);
}

async function docker(args: string[], timeout = 20_000): Promise<{ ok: boolean; out: string }> {
  try {
    const { stdout, stderr } = await run("docker", args, { timeout });
    return { ok: true, out: stdout + stderr };
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message: string };
    return { ok: false, out: `${err.stdout ?? ""}${err.stderr ?? ""}` || err.message };
  }
}

function tcp(host: string, port: number, ms = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(ms, () => done(false));
    s.on("connect", () => done(true));
    s.on("error", () => done(false));
  });
}

// Only on the always-on server, where install-backup.sh has added the timer. Read-only, and a warning, not a failure.
function reportBackup() {
  if (!existsSync("/etc/systemd/system/applyos-backup.timer")) return;
  let text: string | null = null;
  try {
    text = readFileSync(BACKUP_STATUS_FILE, "utf8");
  } catch {
    // No status yet.
  }
  const check = checkBackupStatus(text, Date.now());
  if (check.ok) pass(check.message);
  else warn(`${check.message}\n      fix: ${check.fix}`);
}

async function main() {
  const info = await docker(["info", "--format", "{{.ServerVersion}}"]);
  if (!info.ok) {
    fail("Docker is not running", "open Docker Desktop, wait until it says running, then: pnpm doctor");
    process.exitCode = 1;
    return;
  }
  pass(`Docker daemon is up (${info.out.trim()})`);

  const ps = await docker([...COMPOSE, "ps", "--all", "--format", "json"]);
  const rows = ps.ok ? parseComposePs(ps.out) : [];
  for (const svc of SERVICES) {
    const st = serviceStatus(rows, svc);
    if (st.ok) pass(`service ${svc} is up`);
    else fail(`service ${svc}: ${st.reason}`, "pnpm runtime:up   (restart a single one: docker compose --profile runtime restart " + svc + ")");
  }

  const image = process.env.RUNNER_IMAGE ?? "applyos-runner:dev";
  if ((await docker(["image", "inspect", image, "--format", "{{.Id}}"])).ok) pass(`runner image ${image} is present`);
  else fail(`runner image ${image} is missing`, "pnpm runner:build");

  const workerRow = serviceStatus(rows, "worker");
  if (workerRow.ok) {
    const logs = await docker([...COMPOSE, "logs", "--no-log-prefix", "--tail", "200", "worker"]);
    if (/worker started/.test(logs.out) && !/crashed on startup/.test(logs.out.split("worker started").pop() ?? "")) pass("worker finished starting");
    else fail("worker is running but has not reported 'worker started' (still installing, or crashed)", "docker compose --profile runtime logs --tail 50 worker   then: docker compose --profile runtime restart worker");
  }

  const internet = await tcp("1.1.1.1", 443);
  const hostDns = await dns.lookup(SITE).then(() => true, () => false);
  let proxyEgress = false;
  if (serviceStatus(rows, "egress-proxy").ok || rows.some((r) => r.Service === "egress-proxy" && r.State === "running")) {
    proxyEgress = (await docker([...COMPOSE, "exec", "-T", "egress-proxy", "/usr/local/bin/egress-healthcheck"], 15_000)).ok;
  }
  if (internet) pass("internet reachable from this computer"); else warn("no internet from this computer");
  if (hostDns) pass(`host DNS resolves ${SITE}`); else warn(`host DNS cannot resolve ${SITE}`);
  if (proxyEgress) pass(`egress proxy can reach ${SITE}`); else warn(`egress proxy cannot reach ${SITE}`);
  const d = diagnoseNetwork({ internet, hostDns, proxyEgress });
  if (d.ok) { pass(d.summary); if (d.fix) warn(`to fix host DNS: ${d.fix}`); }
  else fail(d.summary, d.fix);

  reportBackup();

  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`doctor crashed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 2;
});
