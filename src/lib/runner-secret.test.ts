import { describe, expect, it } from "vitest";
import { deriveRunnerSecret, runnerHostName } from "./runner-secret";

const KEY = "k".repeat(32);
describe("runner secret", () => {
  it("is deterministic and bound to app id and attempt", () => {
    const a = deriveRunnerSecret(KEY, "app-1", 0);
    expect(deriveRunnerSecret(KEY, "app-1", 0)).toBe(a);
    expect(deriveRunnerSecret(KEY, "app-2", 0)).not.toBe(a);
    expect(deriveRunnerSecret(KEY, "app-1", 1)).not.toBe(a);
    expect(deriveRunnerSecret("j".repeat(32), "app-1", 0)).not.toBe(a);
  });
  it("rejects short keys", () => {
    expect(() => deriveRunnerSecret("short", "a", 0)).toThrow();
  });
  it("host name", () => expect(runnerHostName("x")).toBe("applyos-run-x"));
});
