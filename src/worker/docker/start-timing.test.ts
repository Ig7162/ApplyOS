import { describe, expect, it } from "vitest";
import { createStartStopwatch } from "./start-timing";

describe("createStartStopwatch", () => {
  it("attributes elapsed time to each marked phase and sums the total", () => {
    let t = 1000;
    const sw = createStartStopwatch(() => t);
    t += 40; sw.mark("create");
    t += 300; sw.mark("start");
    t += 5; sw.mark("ip");
    t += 2500; sw.mark("health");
    t += 120; sw.mark("cdp");
    expect(sw.snapshot()).toEqual({ createMs: 40, startMs: 300, ipMs: 5, healthMs: 2500, cdpMs: 120, totalMs: 2965 });
  });

  it("reports 0 for phases never reached and never goes negative", () => {
    let t = 500;
    const sw = createStartStopwatch(() => t);
    t += 10; sw.mark("create");
    t -= 50; sw.mark("start");
    expect(sw.snapshot()).toMatchObject({ createMs: 10, startMs: 0, ipMs: 0, healthMs: 0, cdpMs: 0 });
  });
});
