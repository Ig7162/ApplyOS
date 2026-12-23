import { describe, expect, it } from "vitest";
import { currentIndex, keyCommand, mergeBatch, stepIndex, swipeCommand, type KeyInput } from "./batch-review";

const at = (h: number) => new Date(Date.UTC(2026, 0, 1, h));
const waiting = (id: string, h: number, reason = "FINAL_REVIEW") => ({ id, company: "c", role: "r", reason, waitingSince: at(h) });
const prepared = (id: string, h: number) => ({ id, company: "c", role: "r", preparedAt: at(h) });
const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, repeat: false, typing: false, ...extra });

describe("batch review", () => {
  it("merges final reviews and prepared applications, oldest first, leaving other handoffs out", () => {
    const merged = mergeBatch([waiting("w3", 3), waiting("captcha", 0, "CAPTCHA"), waiting("w1", 1)], [prepared("p2", 2), prepared("p0", 0)]);
    expect(merged.map((e) => [e.id, e.kind])).toEqual([["p0", "prepared"], ["w1", "waiting"], ["p2", "prepared"], ["w3", "waiting"]]);
  });

  it("keeps the current card across refreshes, else takes what moved into its place", () => {
    expect(currentIndex(["a", "b", "c"], "c", 0)).toBe(2);
    expect(currentIndex(["a", "c"], "b", 1)).toBe(1);
    expect(currentIndex(["a"], "c", 2)).toBe(0);
    expect(currentIndex([], "a", 0)).toBe(-1);
    expect(stepIndex(2, 1, 3)).toBe(0);
    expect(stepIndex(0, -1, 3)).toBe(2);
  });

  it("maps keys, ignoring modifiers, typing and repeated open/discard", () => {
    expect(["j", "k", "o", "d", "x"].map((k) => keyCommand(key(k)))).toEqual(["next", "prev", "open", "discard", null]);
    expect(keyCommand(key("d", { metaKey: true }))).toBeNull();
    expect(keyCommand(key("d", { typing: true }))).toBeNull();
    expect(keyCommand(key("d", { repeat: true }))).toBeNull();
    expect(keyCommand(key("j", { repeat: true }))).toBe("next");
  });

  it("reads horizontal swipes only", () => {
    expect(swipeCommand(-100, 10)).toBe("next");
    expect(swipeCommand(100, 10)).toBe("prev");
    expect(swipeCommand(-100, 90)).toBeNull();
    expect(swipeCommand(20, 0)).toBeNull();
  });
});
