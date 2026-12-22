import { describe, expect, it } from "vitest";
import { ActionError, GuardedActor } from "./greenhouse/actions";
import type { LocatorLike, PageLike } from "./types";

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A page whose fill() on "#slow" ignores any timeout and finishes only when released. Records every start and end. */
function slowPage() {
  const events: string[] = [];
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const values = new Map<string, string>();
  const unused = async (): Promise<never> => {
    throw new Error("unused");
  };
  const locator = (selector: string): LocatorLike => ({
    fill: async (v) => {
      events.push(`start ${selector}`);
      if (selector === "#slow") await gate;
      values.set(selector, v);
      events.push(`end ${selector}`);
    },
    inputValue: async () => {
      events.push(`read ${selector}`);
      return values.get(selector) ?? "";
    },
    count: async () => 1,
    click: unused,
    press: unused,
    pressSequentially: unused,
    isChecked: unused,
    selectOption: unused,
    check: unused,
    setInputFiles: unused,
    nth: () => locator(selector),
    allTextContents: unused,
    getAttribute: unused,
    locator,
  });
  const page: PageLike = { url: () => "", goto: unused, content: unused, locator, waitForLoadState: unused, evaluate: unused };
  return { page, events, release: () => release() };
}

function actorFor(page: PageLike, stuckGraceMs: number) {
  const stuck = { count: 0 };
  const actor = new GuardedActor(page, { fieldTimeoutMs: 20, optionWaitMs: 10, sleep: pause, stuckGraceMs, onStuck: () => void (stuck.count += 1) });
  return { actor, stuck };
}

const codeOf = (p: Promise<void>) => p.then(() => "OK", (e: unknown) => (e instanceof ActionError ? e.code : "OTHER"));

describe("actor action queue", () => {
  it("starts the next action only after the timed-out one settles, and the abandoned one takes no further step", async () => {
    const { page, events, release } = slowPage();
    const { actor, stuck } = actorFor(page, 1000);
    const first = codeOf(actor.fillText("#slow", "a", "text"));
    const second = codeOf(actor.fillText("#next", "b", "text"));
    await pause(60);
    expect(events).toEqual(["start #slow"]);
    release();
    expect(await first).toBe("TIMEOUT");
    expect(await second).toBe("OK");
    // No "read #slow": the aborted action stopped after the call that was already in flight.
    expect(events).toEqual(["start #slow", "end #slow", "start #next", "end #next", "read #next"]);
    expect(stuck.count).toBe(0);
  });

  it("refuses everything once an action never settles, and reports it once", async () => {
    const { page, events, release } = slowPage();
    const { actor, stuck } = actorFor(page, 20);
    const results = await Promise.all(["#slow", "#b", "#c"].map((s) => codeOf(actor.fillText(s, "v", "text"))));
    expect(results).toEqual(["TIMEOUT", "ACTOR_STUCK", "ACTOR_STUCK"]);
    expect(stuck.count).toBe(1);
    release();
    await pause(10);
    expect(await codeOf(actor.fillText("#d", "v", "text"))).toBe("ACTOR_STUCK");
    expect(events).toEqual(["start #slow", "end #slow"]);
  });
});
