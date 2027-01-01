/** The two server setup scripts, run with stand-ins for tailscale, sudo and docker. */
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadPushEnv } from "@/lib/push-env";

let dir: string;
const NAME = "applyos.tail1234.ts.net";

function fake(name: string, body: string) {
  const file = path.join(dir, "bin", name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}
const tailscale = (certs: boolean) => fake("tailscale", `echo "tailscale $*" >>"${dir}/calls"
case "$1 $2" in
  "ip -4") echo 100.64.0.1 ;;
  "status --json") echo '{"CertDomains":${certs ? `["${NAME}"]` : "null"},"Self":{"DNSName":"${NAME}."}}' ;;
esac`);

const base = [
  "RUNNER_SECRET_KEY=r".padEnd(60, "r"),
  "BETTER_AUTH_SECRET=b".padEnd(60, "b"),
  "COMPOSE_FILE=docker-compose.yml:docker-compose.server.yml",
  "TAILSCALE_IP=100.64.0.1",
  "BETTER_AUTH_URL=http://applyos.tail1234.ts.net:3000",
].join("\n");

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "applyos-scripts-"));
  mkdirSync(path.join(dir, "bin"));
  mkdirSync(path.join(dir, "scripts/server"), { recursive: true });
  for (const f of ["configure-env.sh", "setup-push.sh", "setup-theirstack.sh"]) copyFileSync(path.join("scripts/server", f), path.join(dir, "scripts/server", f));
  writeFileSync(path.join(dir, ".env"), `${base}\n`, { mode: 0o600 });
  tailscale(true);
  fake("sudo", 'exec "$@"');
  fake("docker", `echo "docker $*" >>"${dir}/calls"`);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const env = () => readFileSync(path.join(dir, ".env"), "utf8");
const value = (key: string) => new RegExp(`^${key}=(.*)$`, "m").exec(env())?.[1];
const calls = () => {
  try {
    return readFileSync(path.join(dir, "calls"), "utf8");
  } catch {
    return "";
  }
};
function run(script: string, input = "", args: string[] = []) {
  const r = spawnSync("bash", [path.join(dir, "scripts/server", script), ...args], {
    input, encoding: "utf8", timeout: 30_000,
    env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, HOME: dir, APPLYOS_ALLOW_PIPE: "1", APPLYOS_ALLOW_ROOT: "1", NODE_ENV: "test" },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("setup-push.sh", () => {
  it("makes keys the app accepts, never prints the private one, turns on https and recreates", () => {
    const r = run("setup-push.sh", "owner@mail.test\n");
    expect(r.status, r.out).toBe(0);
    const vars = { VAPID_PUBLIC_KEY: value("VAPID_PUBLIC_KEY"), VAPID_PRIVATE_KEY: value("VAPID_PRIVATE_KEY"), VAPID_SUBJECT: value("VAPID_SUBJECT") };
    expect(loadPushEnv(vars).vapid).toMatchObject({ subject: "mailto:owner@mail.test" });
    expect(r.out).not.toContain(vars.VAPID_PRIVATE_KEY);
    expect(value("BETTER_AUTH_URL")).toBe(`https://${NAME}`);
    expect(value("GATEWAY_PUBLIC_URL")).toBe(`wss://${NAME}:8443`);
    expect(calls()).toContain("tailscale serve --bg --https=443 http://127.0.0.1:3000");
    expect(calls()).toContain("up -d --no-deps --force-recreate web worker gateway");
    expect(r.out).toContain(`https://${NAME}`);
    expect(statSync(path.join(dir, ".env")).mode & 0o777).toBe(0o600);
  });

  it("keeps the keys and restarts nothing the second time", () => {
    run("setup-push.sh", "owner@mail.test\n");
    const before = value("VAPID_PRIVATE_KEY");
    writeFileSync(path.join(dir, "calls"), "");
    const r = run("setup-push.sh");
    expect(r.status, r.out).toBe(0);
    expect(value("VAPID_PRIVATE_KEY")).toBe(before);
    expect(env().match(/^VAPID_PUBLIC_KEY=/gm)).toHaveLength(1);
    expect(calls()).not.toContain("--force-recreate");
  });

  it("changes nothing when the tailnet has no HTTPS certificates", () => {
    tailscale(false);
    const before = env();
    const r = run("setup-push.sh", "owner@mail.test\n");
    expect(r.status).not.toBe(0);
    expect(r.out).toContain("HTTPS Certificates");
    expect(env()).toBe(before);
    expect(calls()).not.toContain("docker compose");
  });

  it("changes nothing without a real email address", () => {
    const before = env();
    for (const input of ["", "not-an-email\n", "you@example.com\n"]) expect(run("setup-push.sh", input).status).not.toBe(0);
    expect(env()).toBe(before);
  });

  it("refuses a machine setup-server.sh has not configured", () => {
    writeFileSync(path.join(dir, ".env"), "RUNNER_SECRET_KEY=x\n");
    expect(run("setup-push.sh", "owner@mail.test\n").out).toContain("setup-server.sh");
    expect(env()).toBe("RUNNER_SECRET_KEY=x\n");
  });
});

describe("setup-theirstack.sh", () => {
  const KEY = "eyJhbGciOiJIUzI1NiJ9.payload-part.signature_part";

  it("writes the key without showing it or passing it to another program, then restarts the worker", () => {
    // Every program the script starts records its arguments.
    for (const tool of ["grep", "mv", "chmod", "mktemp", "tail", "dirname"]) {
      const real = execFileSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
      fake(tool, `echo "${tool} $*" >>"${dir}/calls"\nexec ${real} "$@"`);
    }
    const r = run("setup-theirstack.sh", `${KEY}\n`);
    expect(r.status, r.out).toBe(0);
    expect(value("THEIRSTACK_API_KEY")).toBe(KEY);
    expect(r.out).not.toContain(KEY);
    expect(calls()).not.toContain(KEY);
    expect(calls()).toContain("docker compose --profile runtime up -d --no-deps --wait worker");
    expect(statSync(path.join(dir, ".env")).mode & 0o777).toBe(0o600);
    run("setup-theirstack.sh", `${KEY}\n`);
    expect(env().match(/^THEIRSTACK_API_KEY=/gm)).toHaveLength(1);
    expect(value("RUNNER_SECRET_KEY")).toBeDefined();
  });

  it("changes nothing on an empty or odd value", () => {
    const before = env();
    for (const input of ["\n", "two words\n", "a$(id)bcdefghijklmnop\n"]) {
      const r = run("setup-theirstack.sh", input);
      expect(r.status).not.toBe(0);
      expect(r.out).not.toContain("two words");
    }
    expect(env()).toBe(before);
    expect(calls()).toBe("");
  });

  it("removes the key on --remove", () => {
    run("setup-theirstack.sh", `${KEY}\n`);
    expect(run("setup-theirstack.sh", "", ["--remove"]).status).toBe(0);
    expect(value("THEIRSTACK_API_KEY")).toBeUndefined();
  });

  it("will not read a key from something that is not a terminal", () => {
    const r = spawnSync("bash", [path.join(dir, "scripts/server/setup-theirstack.sh")], { input: `${KEY}\n`, encoding: "utf8", env: { PATH: `${path.join(dir, "bin")}:${process.env.PATH}`, HOME: dir, APPLYOS_ALLOW_ROOT: "1", NODE_ENV: "test" } });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("ssh -t");
    expect(value("THEIRSTACK_API_KEY")).toBeUndefined();
  });
});
