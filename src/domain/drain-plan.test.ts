import { describe, expect, it } from "vitest";
import { decideDrain, drainMs, type DrainRun } from "./drain-plan";

const flags = [false, true];
const all: DrainRun[] = (["RUNNING", "AWAITING_HUMAN"] as const).flatMap((state) =>
  flags.flatMap((pressedSubmit) =>
    flags.flatMap((humanInvolved) =>
      flags.flatMap((restartRequeued) =>
        flags.flatMap((graceExpired) => flags.flatMap((maxExpired) => flags.map((canReplay) => ({ state, pressedSubmit, humanInvolved, restartRequeued, graceExpired, maxExpired, canReplay })))),
      ),
    ),
  ),
);

describe("decideDrain", () => {
  it("covers every combination", () => {
    expect(all).toHaveLength(128);
    for (const run of all) {
      const action = decideDrain(run);
      const why = JSON.stringify(run);
      if (run.maxExpired) expect(action, why).toBe("END");
      else if (run.pressedSubmit) expect(action, why).toBe("CONTINUE");
      else if (run.state === "AWAITING_HUMAN") expect(action, why).toBe("PARK");
      else if (!run.graceExpired) expect(action, why).toBe("CONTINUE");
      else if (run.restartRequeued || (run.humanInvolved && !run.canReplay)) expect(action, why).toBe("PARK");
      else expect(action, why).toBe("REQUEUE");
    }
  });

  it("never queues again after a press, or a human whose answers cannot be replayed", () => {
    for (const run of all) {
      if (run.pressedSubmit || (run.humanInvolved && !run.canReplay) || run.state === "AWAITING_HUMAN") expect(decideDrain(run)).not.toBe("REQUEUE");
    }
  });

  it("reads limits from the environment", () => {
    expect(drainMs(undefined, 5)).toBe(5);
    expect(drainMs("", 5)).toBe(5);
    expect(drainMs("abc", 5)).toBe(5);
    expect(drainMs("-1", 5)).toBe(5);
    expect(drainMs("90000", 5)).toBe(90000);
  });
});
