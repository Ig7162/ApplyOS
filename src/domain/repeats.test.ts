import { describe, expect, it } from "vitest";
import { groupRepeats, repeatKey, selectPicks } from "./repeats";

const job = (company: string, title: string, location: string) => ({ company, title, location });

describe("repeatKey", () => {
  it("is shared by the same company, title and place however they are written", () => {
    expect(repeatKey(job("Acme, Inc.", "Entry Level Software Engineer", "Raleigh, NC"))).toBe(repeatKey(job("acme", "Entry-Level  Software Engineer ", "raleigh nc")));
    expect(repeatKey(job("Acme", "Engineer", "Durham, NC, United States"))).toBe(repeatKey(job("Acme", "Engineer", "Durham, NC")));
  });

  it("keeps different roles, levels, languages, places and companies apart", () => {
    const base = repeatKey(job("Acme", "Software Engineer I", "Raleigh, NC"));
    expect(repeatKey(job("Acme", "Software Engineer II", "Raleigh, NC"))).not.toBe(base);
    expect(repeatKey(job("Acme", "Software Engineer I", "Durham, NC"))).not.toBe(base);
    expect(repeatKey(job("Initech", "Software Engineer I", "Raleigh, NC"))).not.toBe(base);
    expect(repeatKey(job("Acme", "C++ Developer", ""))).not.toBe(repeatKey(job("Acme", "C# Developer", "")));
    expect(repeatKey(job("Acme", "C Developer", ""))).not.toBe(repeatKey(job("Acme", "C# Developer", "")));
  });
});

describe("groupRepeats", () => {
  it("keeps the order of first appearance and loses nothing", () => {
    const rows = [{ id: 1, k: "a" }, { id: 2, k: "b" }, { id: 3, k: "a" }];
    expect(groupRepeats(rows, (r) => r.k)).toEqual([{ key: "a", items: [rows[0], rows[2]] }, { key: "b", items: [rows[1]] }]);
  });
});

describe("selectPicks", () => {
  it("takes one per group, and none from a group that already has one queued", () => {
    const groups = groupRepeats(
      [{ id: "1", k: "a", queued: false }, { id: "2", k: "a", queued: false }, { id: "3", k: "b", queued: false }, { id: "4", k: "b", queued: true }],
      (r) => r.k,
    );
    expect(selectPicks(groups)).toEqual(["1"]);
  });
});
