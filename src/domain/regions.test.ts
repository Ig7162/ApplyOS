import { describe, expect, it } from "vitest";
import { REGIONS, usStateCode } from "./regions";

describe("usStateCode", () => {
  it("covers the 50 states, DC and Puerto Rico by name", () => {
    const codes = REGIONS.map((r) => usStateCode(r.name)).filter(Boolean);
    expect(codes).toHaveLength(52);
    expect(new Set(codes).size).toBe(52);
    expect(usStateCode(" north carolina ")).toBe("NC");
    expect(usStateCode("District of Columbia")).toBe("DC");
    expect(usStateCode("Puerto Rico")).toBe("PR");
  });

  it("keeps an abbreviation and is null outside the US", () => {
    expect(usStateCode("nc")).toBe("NC");
    for (const other of ["Ontario", "ON", "England", ""]) expect(usStateCode(other)).toBeNull();
  });
});
