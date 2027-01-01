import { describe, expect, it } from "vitest";
import { currentIndex, keyCommand, mergeBatch, stepIndex, swipeCommand, type KeyInput, isFromLastNight, morningStack, whatsLeft } from "./batch-review";

const at = (h: number) => new Date(Date.UTC(2026, 0, 1, h));
const waiting = (id: string, h: number, reason: "FINAL_REVIEW" | "CAPTCHA" = "FINAL_REVIEW") => ({ id, company: "c", role: "r", reason, waitingSince: at(h), counts: null });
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
    expect(["j", "k", "o", "g", "d", "x"].map((k) => keyCommand(key(k)))).toEqual(["next", "prev", "open", "approve", "discard", null]);
    expect(keyCommand(key("g", { repeat: true }))).toBeNull();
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

describe("morning stack", () => {
  const now = new Date("2026-12-24T08:00:00-05:00");
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
  const card = (id: string, fit: number | null, over: { closed?: boolean; postedDays?: number; seenDays?: number; since?: Date } = {}) => ({
    id, fit, kind: "prepared" as const, company: "Acme", role: "Engineer", since: over.since ?? ago(0.1),
    posting: { postedAt: ago(over.postedDays ?? 1), lastSeenAt: ago(over.seenDays ?? 0), closed: over.closed ?? false },
  });

  it("ranks by fit and closing soon, then oldest, with closed postings last", () => {
    const order = morningStack(
      [
        card("closed", 99, { closed: true }),
        card("low", 40),
        card("unknown", null),
        card("old-post", 75, { postedDays: 30 }),
        card("high", 80),
        card("not-seen", 75, { postedDays: 30, seenDays: 5 }),
        card("older-wait", 40, { since: ago(0.3) }),
      ],
      now,
    ).map((c) => c.id);
    expect(order).toEqual(["old-post", "high", "not-seen", "unknown", "older-wait", "low", "closed"]);
    // One that is ready to send comes before a better fit that still needs a file.
    expect(morningStack([{ ...card("needs-file", 95), done: 0 }, { ...card("ready", 60), done: 2 }, { ...card("unchecked", 90), done: 1 }], now).map((c) => c.id)).toEqual(["ready", "unchecked", "needs-file"]);
  });

  it("knows what was parked last night", () => {
    const w = { enabled: true, startMinute: 23 * 60, endMinute: 7 * 60, timeZone: "America/New_York" };
    expect(isFromLastNight(w, new Date("2026-12-24T02:00:00-05:00"), now)).toBe(true);
    expect(isFromLastNight(w, new Date("2026-12-23T15:00:00-05:00"), now)).toBe(false);
    expect(isFromLastNight(w, new Date("2026-12-23T02:00:00-05:00"), now)).toBe(false);
    expect(isFromLastNight({ ...w, enabled: false }, new Date("2026-12-24T02:00:00-05:00"), now)).toBe(false);
  });

  it("says what is left in plain words", () => {
    expect(whatsLeft("UNKNOWN_FIELD", ["Team", "Why us"])).toBe("2 questions");
    expect(whatsLeft("UNKNOWN_FIELD", ["Team"])).toBe("1 question");
    expect(whatsLeft("UNKNOWN_FIELD", [])).toBe("Questions to answer");
    expect(whatsLeft("FINAL_REVIEW", [])).toBe("Final review");
    expect(whatsLeft("LOGIN_REQUIRED", [])).toBe("Sign-in needed");
    expect(whatsLeft("CAPTCHA", ["x"])).toBe("CAPTCHA to solve");
    expect(whatsLeft("WORKDAY_ACCOUNT", [])).toBe("Workday account to approve");
  });
});
