import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createReloadGate, isHeld, OPS_HOLD_FILE, QUIET_MS, treeSignature } from "./supervisor";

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
