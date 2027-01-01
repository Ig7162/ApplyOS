import { describe, expect, it } from "vitest";
import { pickResume } from "./resume-pick";

const options = [
  { id: "main", label: "Main resume", tech: ["Java", "SQL"] },
  { id: "b", label: "Data", tech: ["Python", "SQL", "Spark"] },
];

describe("pickResume", () => {
  it("takes the one with more of the posting's technologies", () => {
    expect(pickResume(["Python", "SQL", "AWS"], options, null)).toEqual({ id: "b", label: "Data", why: "It has 2 of the 3 technologies in the post.", chosen: false });
  });
  it("keeps the main one on a tie or when the post names none", () => {
    expect(pickResume(["SQL"], options, null)).toMatchObject({ id: "main", why: "No other resume matches the post better." });
    expect(pickResume([], options, null)).toMatchObject({ id: "main", why: "The post names no technologies." });
  });
  it("follows the user's choice, and ignores one that is gone", () => {
    expect(pickResume(["Python"], options, "main")).toMatchObject({ id: "main", why: "You chose it.", chosen: true });
    expect(pickResume(["Python"], options, "deleted")).toMatchObject({ id: "b", chosen: false });
  });
});
