import { describe, expect, it } from "vitest";
import { dropSentences, sentencesOf, trimDraft } from "./draft-repair";

const words = (n: number, end = ".") => `${Array.from({ length: n }, () => "word").join(" ")}${end}`;

describe("a draft that is too long", () => {
  it("is left alone when it fits", () => {
    expect(trimDraft("I like this. A lot.", { words: 10 })).toBe("I like this. A lot.");
  });
  it("keeps the whole sentences that fit", () => {
    expect(trimDraft(`${words(60)} ${words(60)} ${words(60)}`, { words: 150 })).toBe(`${words(60)} ${words(60)}`);
    expect(trimDraft("I build tools. I test them. I like it here very much indeed.", { words: 150, chars: 30 })).toBe("I build tools. I test them.");
  });
  it("is not cut in the middle of a sentence, or down to a fragment", () => {
    expect(trimDraft(words(200), { words: 150 })).toBeNull();
    expect(trimDraft(`Hello. ${words(200)}`, { words: 150 })).toBeNull();
  });
  it("does not end on an abbreviation", () => {
    expect(sentencesOf("I am finishing a B.S. in Computer Science. It ends soon.")).toEqual(["I am finishing a B.S. in Computer Science.", " It ends soon."]);
  });
});

describe("a draft that says one thing too many", () => {
  const good = `${words(20)} ${words(20)}`;
  it("loses only that sentence, and what leans on it", () => {
    expect(dropSentences(`${good} I ran it on AWS. This taught me a lot.`, (s) => s.includes("AWS"))).toBe(good);
  });
  it("is given up when too little is left", () => {
    expect(dropSentences("I like it. I ran it on AWS.", (s) => s.includes("AWS"))).toBeNull();
    expect(dropSentences(`${words(30)} I ran it on AWS.`, (s) => s.includes("AWS"))).toBeNull();
  });
});
