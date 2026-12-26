import { describe, expect, it } from "vitest";
import { applicationRunPayload } from "./payloads";
import { runSignal } from "./signals";

describe("queue schemas", () => {
  it("validates run payloads", () => {
    expect(applicationRunPayload.parse({ applicationId: crypto.randomUUID(), attempt: 0 }).attempt).toBe(0);
    expect(() => applicationRunPayload.parse({ applicationId: "nope", attempt: 0 })).toThrow();
    expect(() => applicationRunPayload.parse({ applicationId: crypto.randomUUID(), attempt: -1 })).toThrow();
  });
  it("validates signals", () => {
    const ok = { kind: "RESUME", attempt: 1, actor: "USER", at: new Date().toISOString() };
    expect(runSignal.parse(ok).kind).toBe("RESUME");
    expect(() => runSignal.parse({ ...ok, kind: "EXPLODE" })).toThrow();
    expect(() => runSignal.parse({ ...ok, actor: "WORKER" })).toThrow();
  });
});

describe("SWAP_RESUME signal", () => {
  const base = { kind: "SWAP_RESUME", attempt: 0, actor: "USER", at: "t" };
  it("needs a tailored resume id", () => {
    expect(runSignal.safeParse({ ...base, tailoredResumeId: "6f1c2b9e-9d0a-4c6e-8f0e-2b6f9a1d3c4e" }).success).toBe(true);
    expect(runSignal.safeParse(base).success).toBe(false);
    expect(runSignal.safeParse({ ...base, tailoredResumeId: "x" }).success).toBe(false);
  });
});
