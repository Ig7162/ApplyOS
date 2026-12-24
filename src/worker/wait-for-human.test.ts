import { describe, expect, it } from "vitest";
import { parseSignalEntries, waitForHuman, type WaitDeps } from "./wait-for-human";
import type { PageLike } from "./automation/types";
import type { RunSignal } from "@/queue/signals";

const page = {} as PageLike;
const sig = (kind: "RESUME" | "CANCEL", attempt = 0): RunSignal => ({ kind, attempt, actor: "USER", at: "t" });

function deps(over: Partial<WaitDeps> & { script?: RunSignal[][]; resolvedAfter?: number }): WaitDeps {
  let polls = 0;
  const script = over.script ?? [];
  let t = 0;
  return {
    page, attempt: 0, timeoutMs: 10_000, signal: new AbortController().signal, startId: "0-0", pollMs: 1000,
    now: () => t,
    readSignals: async (lastId) => { t += 1000; return { signals: script[polls++] ?? [], lastId }; },
    isResolved: async () => over.resolvedAfter !== undefined && polls >= over.resolvedAfter,
    ...over,
  };
}

describe("waitForHuman", () => {
  it("returns RESOLVED when the page check passes", async () => {
    expect(await waitForHuman(deps({ resolvedAfter: 3 }))).toBe("RESOLVED");
  });
  it("returns RESUME / CANCEL from signals", async () => {
    expect(await waitForHuman(deps({ script: [[], [sig("RESUME")]] }))).toBe("RESUME");
    expect(await waitForHuman(deps({ script: [[sig("CANCEL")]] }))).toBe("CANCEL");
  });
  it("ignores signals for a different attempt", async () => {
    expect(await waitForHuman(deps({ script: [[sig("CANCEL", 5)]], timeoutMs: 3000 }))).toBe("TIMEOUT");
  });
  it("times out", async () => {
    expect(await waitForHuman(deps({ timeoutMs: 3000 }))).toBe("TIMEOUT");
  });
  it("aborts", async () => {
    const ac = new AbortController();
    ac.abort();
    expect(await waitForHuman(deps({ signal: ac.signal }))).toBe("ABORTED");
  });
  it("survives page check errors", async () => {
    let n = 0;
    expect(await waitForHuman(deps({ isResolved: async () => { if (n++ < 2) throw new Error("navigating"); return true; } }))).toBe("RESOLVED");
  });
});

describe("parseSignalEntries", () => {
  it("parses valid entries, skips malformed, tracks last id", () => {
    const good = JSON.stringify(sig("RESUME"));
    const out = parseSignalEntries([["1-0", ["data", good]], ["2-0", ["data", "{bad"]], ["3-0", ["other", "x"]], ["4-0", ["data", '{"kind":"X"}']]]);
    expect(out.signals).toHaveLength(1);
    expect(out.lastId).toBe("4-0");
  });
});

describe("waitForHuman resume swap", () => {
  it("runs each SWAP_RESUME once, one at a time, and keeps waiting", async () => {
    const seen: string[] = [];
    let running = 0;
    const swap = (id: string): RunSignal => ({ kind: "SWAP_RESUME", tailoredResumeId: id, attempt: 0, actor: "USER", at: "t" });
    const outcome = await waitForHuman(deps({
      script: [[swap("a"), swap("b")], [{ ...swap("old"), attempt: 1 }], [sig("RESUME")]],
      onSwapResume: async (id) => {
        expect(running).toBe(0);
        running += 1;
        await new Promise((r) => setTimeout(r, 5));
        seen.push(id);
        running -= 1;
      },
    }));
    expect(outcome).toBe("RESUME");
    expect(seen).toEqual(["a", "b"]);
  });
});

describe("waitForHuman idle limit", () => {
  const counting = (lastActivityAt: (reads: number) => number) => {
    let t = 0;
    let reads = 0;
    const d = deps({
      timeoutMs: 100_000,
      now: () => t,
      readSignals: async (lastId) => { t += 1000; reads += 1; return { signals: [], lastId }; },
      idle: { ms: 3000, lastActivityAt: () => lastActivityAt(reads) },
    });
    return { d, reads: () => reads };
  };

  it("times out once the user has been idle long enough", async () => {
    const w = counting(() => 0);
    expect(await waitForHuman(w.d)).toBe("TIMEOUT");
    expect(w.reads()).toBe(3);
  });

  it("waits longer while the user keeps working", async () => {
    const w = counting((reads) => Math.min(reads, 10) * 1000);
    expect(await waitForHuman(w.d)).toBe("TIMEOUT");
    expect(w.reads()).toBe(13);
  });
});

describe("waitForHuman release", () => {
  it("ends the wait once the run has been parked to free its slot", async () => {
    let asked = 0;
    const d = deps({ release: async () => ++asked === 3 });
    expect(await waitForHuman(d)).toBe("RELEASED");
    expect(asked).toBe(3);
  });
});
