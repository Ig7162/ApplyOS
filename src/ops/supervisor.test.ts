import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReloadGate, isHeld, OPS_HOLD_FILE, QUIET_MS, stopCapMs, stopProcess, treeSignature } from "./supervisor";

describe("reload gate", () => {
  it("waits for quiet, reloads once, and respects the hold", () => {
    const gate = createReloadGate("a");
    expect(gate.check("a", 0, false)).toBe(false);
    expect(gate.check("b", 1000, false)).toBe(false);
    expect(gate.check("c", 2000, false)).toBe(false);
    expect(gate.check("c", 2000 + QUIET_MS, true)).toBe(false);
    expect(gate.check("c", 3000 + QUIET_MS, false)).toBe(true);
    expect(gate.check("c", 9000 + QUIET_MS, false)).toBe(false);
  });

  it("notices source and build changes but not tests", () => {
    const root = mkdtempSync(path.join(tmpdir(), "sup-"));
    try {
      mkdirSync(path.join(root, "src"));
      writeFileSync(path.join(root, "src/a.ts"), "1");
      const first = treeSignature(root);
      writeFileSync(path.join(root, "src/a.test.ts"), "1");
      expect(treeSignature(root)).toBe(first);
      writeFileSync(path.join(root, ".build-id"), "b2");
      expect(treeSignature(root)).not.toBe(first);
      expect(isHeld(root)).toBe(false);
      writeFileSync(path.join(root, OPS_HOLD_FILE), "");
      expect(isHeld(root)).toBe(false);
      writeFileSync(path.join(root, ".reload-hold"), "");
      expect(isHeld(root)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("stopping a service", () => {
  afterEach(() => void vi.useRealTimers());

  function fake() {
    const events = new EventEmitter();
    const signals: unknown[] = [];
    const proc = {
      exitCode: null,
      once: (name: string, fn: () => void) => events.once(name, fn),
      kill: (signal?: unknown) => (signals.push(signal), true),
    };
    return { proc: proc as never, signals, exit: () => events.emit("exit") };
  }

  it("gives only the worker the time to drain", () => {
    expect(stopCapMs("src/worker/index.ts", {})).toBe(190_000);
    expect(stopCapMs("src/worker/index.ts", { DRAIN_MAX_MS: "60000" })).toBe(70_000);
    expect(stopCapMs("src/gateway/index.ts", {})).toBe(15_000);
    expect(stopCapMs("src/ops/index.ts", {})).toBe(15_000);
  });

  it("waits for the worker to finish draining", async () => {
    vi.useFakeTimers();
    const p = fake();
    let done = false;
    void stopProcess(p.proc, 190_000).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(180_000);
    expect(done).toBe(false);
    expect(p.signals).toEqual(["SIGTERM"]);
    p.exit();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(p.signals).toEqual(["SIGTERM"]);
  });

  it("kills a worker that never answers", async () => {
    vi.useFakeTimers();
    const p = fake();
    void stopProcess(p.proc, 190_000);
    await vi.advanceTimersByTimeAsync(190_000);
    expect(p.signals).toEqual(["SIGTERM", "SIGKILL"]);
    p.exit();
  });
});
