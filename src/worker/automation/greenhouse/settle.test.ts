import { describe, expect, it } from "vitest";
import { boundedWait } from "./settle";

describe("boundedWait", () => {
  it("true when the work finishes in time", async () => {
    expect(await boundedWait(() => Promise.resolve(), 50)).toBe(true);
  });

  it("false on timeout, without waiting for the work", async () => {
    const t0 = Date.now();
    expect(await boundedWait(() => new Promise<void>(() => undefined), 20)).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("false (not a throw) when the work rejects, even after the timeout", async () => {
    expect(await boundedWait(() => Promise.reject(new Error("boom")), 50)).toBe(false);
    let reject: (e: Error) => void = () => undefined;
    const late = new Promise<void>((_, r) => void (reject = r));
    expect(await boundedWait(() => late, 10)).toBe(false);
    reject(new Error("late")); // must not surface as an unhandled rejection
    await new Promise((r) => setTimeout(r, 5));
  });
});
