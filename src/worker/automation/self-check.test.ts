import { describe, expect, it } from "vitest";
import { ActionError } from "./greenhouse/actions";
import { holds, selfCheck, type Shown } from "./self-check";

describe("holds", () => {
  it("allows the site's own formatting and catches an emptied or changed field", () => {
    expect(holds({ key: "a", kind: "tel", expected: ["9105550188"] }, { filled: true, value: "(910) 555-0188" })).toBe(true);
    expect(holds({ key: "a", kind: "text", expected: ["Zelda"] }, { filled: false })).toBe(false);
    expect(holds({ key: "a", kind: "text", expected: ["Zelda"] }, { filled: true, value: "Bob" })).toBe(false);
    expect(holds({ key: "a", kind: "select", expected: ["Yes"], options: ["Yes", "No"] }, { filled: true, value: "No", options: ["Yes", "No"] })).toBe(false);
    expect(holds({ key: "a", kind: "select", expected: ["Yes"], options: ["Yes", "No"] }, { filled: true, options: ["No", "Maybe"] })).toBe(false);
  });
});

describe("selfCheck", () => {
  it("writes a lost answer once more, and gives up to the user when it will not stay", async () => {
    const shown = new Map<string, Shown>([["a", { filled: false }], ["b", { filled: false }], ["c", { filled: true, value: "ok" }]]);
    const writes: string[] = [];
    const result = await selfCheck(
      ["a", "b", "c"].map((key) => ({ key, kind: "text", expected: ["ok"] })),
      {
        read: async () => shown,
        refill: async (key) => {
          writes.push(key);
          if (key === "b") throw new ActionError("NOT_STUCK");
          shown.set(key, { filled: true, value: "ok" });
        },
      },
      new AbortController().signal,
    );
    expect(writes).toEqual(["a", "b"]);
    expect(result).toEqual({ checked: 3, refilled: 1, lost: ["b"] });
  });
});
