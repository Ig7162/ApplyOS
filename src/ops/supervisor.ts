/**
 * `node --import tsx src/ops/supervisor.ts <entry>`: runs the entry and restarts it (SIGTERM first) when src/ changes, so a
 * patch goes live without recreating the container or reinstalling. Polls file times, which also works on macOS bind mounts.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DRAIN_ACK_SLACK_MS, DRAIN_MAX_MS, drainMs } from "../domain/drain-plan";

export const POLL_MS = 1000;
/** The tree must be unchanged this long before a reload, so a patch extracting many files reloads once. */
export const QUIET_MS = 3000;
/** Holds every supervisor (apply-patch and the auto-updater, while files and database are half changed). */
export const HOLD_FILE = ".reload-hold";
/** Holds only the ops process, so it is not restarted in the middle of checking its own update. */
export const OPS_HOLD_FILE = ".ops-reload-hold";
/** A forgotten hold file (crashed script) is ignored after this. */
export const HOLD_MAX_MS = 10 * 60_000;
const STOP_CAP_MS = 15_000;

/** The worker drains on SIGTERM (worker/drain.ts) and exits when done, so it gets that long before SIGKILL. */
export function stopCapMs(entry: string, env: Record<string, string | undefined> = process.env): number {
  return entry.includes("src/worker/") ? drainMs(env.DRAIN_MAX_MS, DRAIN_MAX_MS) + DRAIN_ACK_SLACK_MS : STOP_CAP_MS;
}

/** SIGTERM is the request and the exit is the answer. SIGKILL only once `capMs` is up. */
export async function stopProcess(proc: Pick<ChildProcess, "exitCode" | "once" | "kill">, capMs: number): Promise<void> {
  if (proc.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
  proc.kill("SIGTERM");
  const kill = setTimeout(() => proc.kill("SIGKILL"), capMs);
  await exited;
  clearTimeout(kill);
}

/** Every source file's size and time, plus the build id. Tests do not count. */
export function treeSignature(root: string): string {
  const parts: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts|mjs|json)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        const s = statSync(full, { throwIfNoEntry: false });
        if (s) parts.push(`${full}:${s.mtimeMs}:${s.size}`);
      }
    }
  };
  walk(path.join(root, "src"));
  return `${parts.sort().join("|")}#${readBuildId(root) ?? ""}`;
}

export function readBuildId(root: string): string | null {
  const file = path.join(root, ".build-id");
  return existsSync(file) ? readFileSync(file, "utf8").trim() || null : null;
}

export function isHeld(root: string, files: readonly string[] = [HOLD_FILE], now = Date.now()): boolean {
  return files.some((f) => {
    const s = statSync(path.join(root, f), { throwIfNoEntry: false });
    return s !== undefined && now - s.mtimeMs < HOLD_MAX_MS;
  });
}

/** Pure debounce: reload once the signature differs from the running one and has stopped moving. */
export function createReloadGate(running: string) {
  let current = running;
  let seen = running;
  let since = 0;
  return {
    check(signature: string, now: number, held: boolean): boolean {
      if (signature !== seen) {
        seen = signature;
        since = now;
      }
      if (held || signature === current || now - since < QUIET_MS) return false;
      current = signature;
      return true;
    },
  };
}

function main(entry: string) {
  const root = process.cwd();
  const holds = entry.includes("src/ops/") ? [HOLD_FILE, OPS_HOLD_FILE] : [HOLD_FILE];
  let child: ChildProcess | null = null;
  let stopping = false;
  let busy = false;
  let crashes = 0;
  let startedAt = 0;
  let retry: NodeJS.Timeout | undefined;
  const say = (msg: string) => console.log(JSON.stringify({ level: 30, time: Date.now(), msg: `supervisor: ${msg}`, entry }));

  const start = () => {
    clearTimeout(retry);
    startedAt = Date.now();
    const env = { ...process.env, BUILD_ID: readBuildId(root) ?? process.env.BUILD_ID ?? "" };
    const proc = spawn(process.execPath, ["--import", "tsx", entry], { stdio: "inherit", env });
    child = proc;
    proc.on("exit", (code, signal) => {
      if (child !== proc) return; // stopped on purpose
      child = null;
      crashes = Date.now() - startedAt > 60_000 ? 1 : crashes + 1;
      const wait = Math.min(60_000, 2000 * 2 ** (crashes - 1));
      say(`process exited (${signal ?? code}); starting again in ${wait / 1000}s or on the next change`);
      retry = setTimeout(start, wait);
    });
  };

  let stopped: Promise<void> = Promise.resolve();
  /** A second caller (shutdown during a reload) waits for the same child, which may still be draining. */
  const stop = (): Promise<void> => {
    clearTimeout(retry);
    const proc = child;
    child = null;
    if (proc) stopped = stopProcess(proc, stopCapMs(entry));
    return stopped;
  };

  let gate = createReloadGate(treeSignature(root));
  start();
  setInterval(() => {
    if (busy || stopping) return;
    let signature: string;
    try {
      signature = treeSignature(root);
    } catch (e) {
      say(`could not read the source tree (${e instanceof Error ? e.name : "unknown"}); looking again`); // mid-checkout
      return;
    }
    if (!gate.check(signature, Date.now(), isHeld(root, holds))) return;
    busy = true;
    say("source changed; restarting");
    crashes = 0;
    void stop().then(async () => {
      // A drain takes minutes: a patch or update may have started meanwhile.
      while (!stopping && isHeld(root, holds)) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      try {
        gate = createReloadGate(treeSignature(root)); // what starts now already has every change so far
      } catch {
        // mid-checkout: the old gate reloads once more
      }
      busy = false;
      if (!stopping) start();
    });
  }, POLL_MS);

  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    void stop().then(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

const entryArg = process.argv[2];
if (entryArg && import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(entryArg);
