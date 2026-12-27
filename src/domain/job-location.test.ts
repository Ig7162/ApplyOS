import { describe, expect, it } from "vitest";
import { classifyLocation } from "./job-location";

const prefs = { cities: ["Wilmington", "Raleigh", "Cary", "Charlotte"], states: ["NC"] };
const tier = (text: string, extra: { country?: string | null; remoteFlag?: boolean | null } = {}) => classifyLocation({ text, ...extra }, prefs).tier;

describe("classifyLocation", () => {
  it("ranks preferred cities first", () => {
    expect(tier("Raleigh, NC")).toBe("PREFERRED_CITY");
    expect(tier("Charlotte, North Carolina, United States")).toBe("PREFERRED_CITY");
    expect(tier("Wilmington, NC")).toBe("PREFERRED_CITY");
  });
  it("does not treat a same-named city in another state as preferred", () => {
    expect(tier("Charlotte, VT")).toBe("US");
    expect(tier("Cary, IL")).toBe("US");
  });
  it("ranks other NC places next, then remote US, then the rest of the US", () => {
    expect(tier("Durham, NC")).toBe("PREFERRED_STATE");
    expect(tier("Remote - US")).toBe("REMOTE_US");
    expect(tier("Remote")).toBe("REMOTE_US");
    expect(tier("Austin, TX")).toBe("US");
    expect(tier("San Francisco, California")).toBe("US");
    expect(tier("New York, NY")).toBe("US");
  });
  it("scores several places by the best one", () => {
    expect(tier("San Francisco, CA; Raleigh, NC; London, UK")).toBe("PREFERRED_CITY");
    expect(tier("Austin, TX | Remote")).toBe("REMOTE_US");
  });
  it("rejects places outside the US", () => {
    expect(tier("London, United Kingdom")).toBe("OTHER");
    expect(tier("Toronto, ON, Canada")).toBe("OTHER");
    expect(tier("Remote - Europe")).toBe("OTHER");
    expect(tier("Bengaluru, India")).toBe("OTHER");
    expect(tier("Remote, Canada")).toBe("OTHER");
    expect(tier("Berlin")).toBe("OTHER");
    expect(tier("Remote - EMEA")).toBe("OTHER");
  });
  it.each([
    "Vienna, VA",
    "Vienna, Virginia",
    "Vienna, VA 22180",
    "Vienna, VA, United States",
    "Vienna, VA (Hybrid)",
    "Paris, TX",
    "London, KY",
    "Athens, GA",
    "Dublin, OH",
    "Dublin, CA",
    "Cambridge, MA",
    "Melbourne, Florida",
    "Vancouver, WA",
  ])("lets the US state win over a foreign city name: %s", (text) => {
    expect(tier(text)).toBe("US");
  });
  it.each([
    "Vienna, Austria",
    "London, UK",
    "Paris",
    "Vienna",
    "Toronto, CA",
    "Berlin, DE",
    "Bangalore, IN",
    "Tel Aviv, IL",
    "Dublin, CA, Ireland",
    "Toronto, Ontario, CA",
  ])("keeps a foreign place outside the US: %s", (text) => {
    expect(tier(text)).toBe("OTHER");
  });
  it("does not confuse look-alike names", () => {
    expect(tier("Indianapolis, Indiana")).toBe("US");
    expect(tier("Santa Fe, New Mexico")).toBe("US");
    expect(tier("Israel")).toBe("OTHER");
  });
  it("uses the country the job board gives", () => {
    expect(tier("Remote", { country: "US" })).toBe("REMOTE_US");
    expect(tier("HQ", { country: "Germany" })).toBe("OTHER");
    expect(tier("Remote", { country: "United States" })).toBe("REMOTE_US");
  });
  it("treats an unnamed multi-location as possibly US and unknown text as not US", () => {
    expect(tier("2 Locations")).toBe("US");
    expect(tier("Headquarters")).toBe("OTHER");
  });
  it("reports remote separately", () => {
    expect(classifyLocation({ text: "Raleigh, NC; Remote" }, prefs).remote).toBe(true);
    expect(classifyLocation({ text: "Raleigh, NC" }, prefs).remote).toBe(false);
    expect(classifyLocation({ text: "Raleigh, NC", remoteFlag: true }, prefs).remote).toBe(true);
  });
});
