import { describe, expect, it, vi } from "vitest";
import { intentLabels } from "./intent";
import type { AiSession } from "./session";

const session = (linked: string | undefined) => {
  const ask = vi.fn(async () => ({ ok: false }) as never);
  const record = vi.fn();
  const ai = { context: { job: { company: "Acme" } }, ask, intents: { get: () => linked, record } } as unknown as AiSession;
  return { ai, ask, record };
};
const run = (ai: AiSession, label: string) =>
  intentLabels(ai, { fullName: "T", email: "t@example.com" }, [{ key: "k", label, kind: "radio", required: true, options: ["Yes", "No"] }], {
    signal: new AbortController().signal,
    log: () => undefined,
  });

describe("linked wordings", () => {
  it("uses a linked intent with no model call", async () => {
    const s = session("RELOCATION");
    expect((await run(s.ai, "Would a move to our HQ work for you?")).get("k")).toBe("Are you willing to relocate?");
    expect(s.ask).not.toHaveBeenCalled();
    expect(s.record).toHaveBeenCalledWith("Would a move to our HQ work for you?", "RELOCATION");
  });

  it("applies the same guards to a linked intent", async () => {
    const s = session("RELOCATION");
    expect((await run(s.ai, "Would a move to our HQ not work for you?")).size).toBe(0);
    expect((await run(s.ai, "Would you need help to move to our HQ?")).size).toBe(0);
  });

  it("never classifies an unlinked wording again", async () => {
    const s = session("NONE");
    expect((await run(s.ai, "Would a move to our HQ work for you?")).size).toBe(0);
    expect(s.ask).not.toHaveBeenCalled();
  });
});
