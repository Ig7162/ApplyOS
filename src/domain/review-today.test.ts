import { describe, expect, it } from "vitest";
import type { Ending } from "./ending";
import { nextUp, todayRows } from "./review-today";
import type { TurnCounts } from "./turn";

const turn = (t: Partial<TurnCounts> = {}): TurnCounts => ({ ready: 0, check: 0, answer: 0, signIn: 0, ...t });
const deck = (questions = 0, finishable = 0) => ({ questions, finishable, waitingJobs: questions > 0 ? 2 : 0 });

describe("the rows of Today", () => {
  it("one row per move, in order, each with its number", () => {
    const rows = todayRows(turn({ ready: 20, check: 3, answer: 30, signIn: 47 }), deck(69, 23));
    expect(rows.map((r) => [r.id, r.title, r.count])).toEqual([
      ["ready", "20 applications ready to submit", 20],
      ["questions", "69 questions would finish 23 jobs", 69],
      ["signin", "47 applications need a sign-in or check", 47],
      ["rest", "Everything else", 33],
    ]);
  });

  it("says one thing in the singular", () => {
    expect(todayRows(turn({ ready: 1, signIn: 1 }), deck()).map((r) => r.title)).toEqual(["1 application ready to submit", "1 application needs a sign-in or check"]);
  });

  it("leaves out every row with nothing in it", () => {
    expect(todayRows(turn(), deck())).toEqual([]);
    expect(todayRows(turn({ ready: 2 }), deck()).map((r) => r.id)).toEqual(["ready"]);
    expect(todayRows(turn(), deck(4)).map((r) => r.id)).toEqual(["questions"]);
    expect(todayRows(turn({ signIn: 2 }), deck()).map((r) => r.id)).toEqual(["signin"]);
  });

  it("keeps Everything else last while anything else waits, counted or not", () => {
    expect(todayRows(turn({ check: 1 }), deck()).map((r) => r.id)).toEqual(["rest"]);
    expect(todayRows(turn({ answer: 1 }), deck()).map((r) => r.id)).toEqual(["rest"]);
    // Running, queued, unfinished and the like.
    expect(todayRows(turn(), deck(), 3).map((r) => r.id)).toEqual(["rest"]);
    expect(todayRows(turn({ ready: 1 }), deck(2), 1).map((r) => r.id)).toEqual(["ready", "questions", "rest"]);
  });
});

describe("Next up", () => {
  const item = (id: string, ending: Ending | null, day: number) => ({ id, ending, since: new Date(Date.UTC(2026, 11, day)) });
  const ids = (list: { id: string }[]) => list.map((i) => i.id);

  it("ready ones first, then the newest saved", () => {
    const list = [item("old-answer", "ANSWER", 1), item("old-ready", "READY", 2), item("new-sign", "SIGN_IN", 20), item("new-ready", "READY", 10), item("check", "CHECK", 15)];
    expect(ids(nextUp(list))).toEqual(["new-ready", "old-ready", "new-sign", "check"]);
    expect(ids(nextUp(list, 2))).toEqual(["new-ready", "old-ready"]);
  });

  it("keeps the given order on a tie and leaves the list as it was", () => {
    const list = [item("a", "ANSWER", 3), item("b", "CHECK", 3), item("c", "SIGN_IN", 3)];
    expect(ids(nextUp(list))).toEqual(["a", "b", "c"]);
    expect(ids(list)).toEqual(["a", "b", "c"]);
  });

  it("never offers what cannot be done, or what has nothing to say", () => {
    expect(ids(nextUp([item("cant", "CANT", 9), item("none", null, 8), item("ok", "ANSWER", 1)]))).toEqual(["ok"]);
  });
});
