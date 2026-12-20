import { describe, expect, it } from "vitest";
import { extractMinYears } from "./job-experience";

describe("extractMinYears", () => {
  it("finds plain requirements", () => {
    expect(extractMinYears("Requires 3+ years of experience with Java.")).toBe(3);
    expect(extractMinYears("At least 2 years of professional experience")).toBe(2);
    expect(extractMinYears("Minimum of five years' experience in backend development")).toBe(5);
    expect(extractMinYears("experience: 4 years")).toBe(4);
  });
  it("uses the low end of a range", () => {
    expect(extractMinYears("1-3 years of experience")).toBe(1);
    expect(extractMinYears("2 to 4 years of experience")).toBe(2);
    expect(extractMinYears("0-2 years experience")).toBe(0);
  });
  it("takes the largest requirement", () => {
    expect(extractMinYears("3+ years of Java experience and 1+ year of React experience")).toBe(3);
  });
  it("ignores preferred and unrelated mentions", () => {
    expect(extractMinYears("2+ years of experience preferred")).toBeNull();
    expect(extractMinYears("Bonus: 3 years of experience with Kafka")).toBeNull();
    expect(extractMinYears("We were founded 15 years ago and have offices in five cities.")).toBeNull();
    expect(extractMinYears("Join a team that has grown for 10 years")).toBeNull();
  });
  it("returns null when nothing is asked", () => {
    expect(extractMinYears("New grads welcome. Build things with us.")).toBeNull();
    expect(extractMinYears("")).toBeNull();
  });
});
