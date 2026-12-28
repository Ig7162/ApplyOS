import { describe, expect, it } from "vitest";
import { pressDeviceName, pressLine, UNKNOWN_DEVICE } from "./submit-press";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)";

describe("pressDeviceName", () => {
  it.each([
    [`${MAC} Chrome/143.0.0.0 Safari/537.36`, "Chrome on a Mac"],
    [`${MAC} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`, "Edge on a Mac"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15", "Safari on a Mac"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1", "Chrome on an iPhone"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148", "Safari on an iPhone"],
    ["Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/143.0.0.0 Safari/537.36", "An automated browser on a Linux computer"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0", "Firefox on a Windows PC"],
    ["curl/8.5.0", UNKNOWN_DEVICE],
    [undefined, UNKNOWN_DEVICE],
  ])("%s", (ua, name) => {
    expect(pressDeviceName(ua)).toBe(name);
  });
});

describe("pressLine", () => {
  const at = new Date("2026-12-28T17:18:00Z");
  it("says what, from where, when, and since when that device was signed in", () => {
    expect(pressLine({ kind: "SUBMIT", device: "Chrome on a Mac", signedInAt: new Date("2026-12-26T20:02:00Z"), createdAt: at, lastAt: at }).replace(/\u202f/g, " ")).toBe(
      "Submit was pressed in ApplyOS from Chrome on a Mac, Dec 28, 5:18 PM UTC. That device signed in on Dec 26, 8:02 PM UTC.",
    );
  });
  it("gives the span of a longer time in control", () => {
    const line = pressLine({ kind: "CONTROL", device: UNKNOWN_DEVICE, signedInAt: null, createdAt: at, lastAt: new Date("2026-12-28T17:21:00Z") }).replace(/\u202f/g, " ");
    expect(line).toBe("The live view was controlled from an unknown device, Dec 28, 5:18 PM UTC to Dec 28, 5:21 PM UTC.");
  });
});
