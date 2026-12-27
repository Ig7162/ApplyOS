import { describe, expect, it } from "vitest";
import { KEYSYM, textToKeysyms } from "./keysym";

describe("textToKeysyms", () => {
  it("maps Latin-1 to itself and other characters to the Unicode range", () => {
    expect(textToKeysyms("Aé€")).toEqual([0x41, 0xe9, 0x010020ac]);
  });
  it("maps newlines and tabs to keys and drops other control characters", () => {
    expect(textToKeysyms("\n\t\u0000\u007f")).toEqual([KEYSYM.enter, KEYSYM.tab]);
  });
});
