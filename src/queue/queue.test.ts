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
