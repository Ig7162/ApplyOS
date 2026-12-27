import { describe, expect, it } from "vitest";
import { isMasked, isPrivateArea, judgeField, knownText, MASK, paint, parseVisionReply, pixelState, type Bitmap, type Judged, type Observation } from "./visual-check";

const blank = (width = 120, height = 30): Bitmap => ({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
const inked = () => {
  const img = blank();
  paint(img, { x: 10, y: 10, w: 6, h: 6 }, [0, 0, 0]);
  return img;
};
const now = (over: Partial<Observation> = {}): Observation => ({ found: true, pick: false, shown: "", invalid: false, red: false, error: "", covered: false, ...over });
const judge = (over: Partial<Judged>) => judgeField({ kind: "text", expected: ["Ada"], now: now(), pixels: "INK", ...over });

describe("judgeField", () => {
  it("passes a box that shows its value", () => expect(judge({})).toBeNull());
  it("does nothing when nothing can be told", () => {
    expect(judge({ pixels: "UNKNOWN" })).toBeNull();
    expect(judge({ now: now({ found: false, covered: true }) })).toBeNull();
    expect(judge({ kind: "radio", pixels: "BLANK" })).toBeNull();
  });
  it("catches an empty-looking, unchanged, covered or complained-about box", () => {
    expect(judge({ pixels: "BLANK" })).toBe("BLANK");
    expect(judge({ pixels: "UNCHANGED" })).toBe("UNCHANGED");
    expect(judge({ now: now({ covered: true }) })).toBe("COVERED");
    const clean = { invalid: false, red: false, error: "" };
    expect(judge({ now: now({ invalid: true }), before: clean })).toBe("INVALID");
    expect(judge({ now: now({ error: "This field is required" }), before: clean })).toBe("ERROR");
    // With no look from before nothing says it is new: a doubt only.
    expect(judge({ now: now({ invalid: true }) })).toBe("RED");
  });
  it("ignores what was there before, hints, and red without a before", () => {
    expect(judge({ now: now({ invalid: true }), before: { invalid: true, red: false, error: "" } })).toBeNull();
    expect(judge({ now: now({ error: "We will email you here" }) })).toBeNull();
    const clean = { invalid: false, red: false, error: "" };
    expect(judge({ now: now({ error: "Please complete all required fields" }), before: clean })).toBeNull();
    expect(judge({ now: now({ invalid: true, error: "Required" }), before: { ...clean, error: "Required" } })).toBeNull();
    expect(judge({ now: now({ red: true }) })).toBeNull();
    expect(judge({ now: now({ red: true }), before: { invalid: false, red: false, error: "" } })).toBe("RED");
  });
  it("judges a pick by what the control shows", () => {
    const pick = (shown: string) => judge({ kind: "combobox", expected: ["United States"], options: ["United States", "Canada"], now: now({ pick: true, shown }) });
    expect(pick("Select...")).toBe("PLACEHOLDER");
    expect(pick("")).toBeNull();
    const asked = now({ pick: true, shown: "", around: "School" });
    const school = (around: string) => judge({ kind: "combobox", expected: ["UNC Wilmington"], now: { ...asked, around }, before: { ...asked, error: "" } });
    expect(school("School")).toBe("PLACEHOLDER");
    expect(school("School University of North Carolina Wilmington x")).toBeNull();
    expect(pick("Canada")).toBe("WRONG_OPTION");
    expect(pick("United States +1")).toBeNull();
    expect(pick("US")).toBeNull();
    expect(judge({ kind: "combobox", expected: ["LinkedIn"], now: now({ pick: true, shown: "", around: "Source LinkedIn x" }), pixels: "UNCHANGED" })).toBeNull();
  });
});

describe("images", () => {
  it("tells blank, unchanged and drawn boxes apart", () => {
    expect(pixelState(blank(), undefined, false, false)).toBe("BLANK");
    expect(pixelState(inked(), inked(), false, false)).toBe("UNCHANGED");
    expect(pixelState(inked(), blank(), false, false)).toBe("INK");
    expect(pixelState(blank(20, 10), undefined, false, false)).toBe("UNKNOWN");
  });
  it("verifies a mask pixel by pixel", () => {
    const img = blank();
    const r = { x: 5, y: 5, w: 20, h: 10 };
    expect(isMasked(img, [r])).toBe(false);
    paint(img, r, MASK);
    expect(isMasked(img, [r])).toBe(true);
    paint(img, { x: 6, y: 6, w: 1, h: 1 }, [255, 255, 255]);
    expect(isMasked(img, [r])).toBe(false);
  });
});

describe("privacy and replies", () => {
  it("rules private areas out", () => {
    for (const text of ["Gender", "Voluntary Self-Identification", "Signature", "Social Security Number", "Enter the verification code", "Password", "Sign in"]) expect(isPrivateArea(text)).toBe(true);
    expect(isPrivateArea("Which office do you prefer?")).toBe(false);
  });
  it("collects the candidate's words and phone digits", () => {
    const known = knownText("Ada Lovelace", { phone: "(910) 555-0123", nested: ["Analytical Engines Ltd"], flag: "yes" });
    expect(known.terms).toEqual(expect.arrayContaining(["ada lovelace", "ada", "lovelace", "analytical", "engines"]));
    expect(known.terms).not.toContain("yes");
    expect(known.digits).toEqual(["5550123"]);
  });
  it("accepts only the fixed reply shape", () => {
    expect(parseVisionReply('```json\n{"action":"open_list","mark":2,"widget":"dropdown"}\n```')).toEqual({ action: "open_list", mark: 2, widget: "dropdown" });
    expect(parseVisionReply('{"action":"click","x":10,"y":20}')).toBeNull();
    expect(parseVisionReply("the second one")).toBeNull();
  });
});
