import { describe, expect, it } from "vitest";
import { createSelectFiller } from "./select-filler";
import type { FillerContext, FormFiller, StepResult } from "./types";

const named = (name: string, host: string): FormFiller => ({
  matches: (u) => u.includes(host),
  async *run(): AsyncGenerator<StepResult> {
    yield { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: async () => name === "x" };
  },
});
const ctx = (jobUrl: string) => ({ jobUrl }) as FillerContext;

describe("createSelectFiller", () => {
  const gh = named("gh", "greenhouse");
  const fallback = named("fallback", "");
  const sel = createSelectFiller([gh], fallback);

  it("uses the specific adapter when it matches, else the fallback", async () => {
    const a = (await sel.run(ctx("https://boards.greenhouse.io/a")).next()).value as Extract<StepResult, { kind: "NEEDS_HUMAN" }>;
    const b = (await sel.run(ctx("https://jobs.lever.co/a")).next()).value as Extract<StepResult, { kind: "NEEDS_HUMAN" }>;
    expect(await a.isResolved({} as never)).toBe(false);
    expect(await b.isResolved({} as never)).toBe(false);
    expect(sel.matches("https://anything.example")).toBe(true);
  });

  it("dispatches by jobUrl", async () => {
    const calls: string[] = [];
    const spy = (n: string, host: string): FormFiller => ({
      matches: (u) => u.includes(host),
      async *run() { calls.push(n); },
    });
    const s = createSelectFiller([spy("gh", "greenhouse")], spy("fb", ""));
    await s.run(ctx("https://boards.greenhouse.io/a")).next();
    await s.run(ctx("https://x.example/a")).next();
    expect(calls).toEqual(["gh", "fb"]);
  });
});
