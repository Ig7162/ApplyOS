import { describe, expect, it } from "vitest";
import { stubFiller } from "./stub-filler";
import type { LocatorLike, PageLike, StepResult } from "./types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";

const unused = {
  press: async () => undefined,
  pressSequentially: async () => undefined,
  inputValue: async () => "",
  isChecked: async () => false,
  selectOption: async () => undefined,
  check: async () => undefined,
  setInputFiles: async () => undefined,
  nth: (): LocatorLike => ({ ...unused, count: async () => 0, fill: async () => undefined, click: async () => undefined, nth: unused.nth }),
  allTextContents: async () => [],
  getAttribute: async () => null,
  locator: (): LocatorLike => ({ ...unused, count: async () => 0, fill: async () => undefined, click: async () => undefined }),
};

/** A scripted fake site: url -> which markers exist. */
function fakePage(site: Record<string, string[]>, transitions: Record<string, string>) {
  let url = "http://f/job/basic";
  const calls: string[] = [];
  const page: PageLike = {
    url: () => url,
    goto: async (u) => void (url = u),
    waitForLoadState: async () => {},
    content: async () => "",
    evaluate: async () => {
      throw new Error("unused by the stub filler");
    },
    locator: (sel): LocatorLike => ({
      ...unused,
      count: async () => ((site[url] ?? []).includes(sel) ? 1 : 0),
      fill: async (v) => void calls.push(`fill ${sel}=${v}`),
      click: async () => {
        calls.push(`click ${sel}`);
        url = transitions[url] ?? url;
      },
    }),
  };
  return { page, calls, setUrl: (u: string) => (url = u) };
}

const profile = {
  fullName: "Ada",
  email: "ada@example.com",
  answers: buildCandidateAnswers(
    { schemaVersion: 1, basics: { fullName: "Ada", email: "ada@example.com", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
    {},
  ),
  resume: null,
};
const site = {
  "http://f/job/basic": ["[data-applyos-form]"],
  "http://f/captcha": ["[data-applyos-captcha]"],
  "http://f/review": ["[data-applyos-review]"],
};

describe("stub filler", () => {
  it("fills, stops for CAPTCHA, then for final review, then reports SUBMITTED", async () => {
    const f = fakePage(site, { "http://f/job/basic": "http://f/captcha" });
    const gen = stubFiller.run({ page: f.page, jobUrl: "http://f/job/basic", signal: new AbortController().signal, profile });

    expect((await gen.next()).value).toEqual({ kind: "CONTINUE" });
    expect(f.calls).toEqual(['fill input[name="fullName"]=Ada', 'fill input[name="email"]=ada@example.com', "click [data-applyos-next]"]);

    const captcha = (await gen.next()).value as Extract<StepResult, { kind: "NEEDS_HUMAN" }>;
    expect(captcha).toMatchObject({ kind: "NEEDS_HUMAN", reason: "CAPTCHA" });
    expect(await captcha.isResolved(f.page)).toBe(false);
    const before = f.calls.length;
    f.setUrl("http://f/review"); // human solved it
    expect(await captcha.isResolved(f.page)).toBe(true);
    expect(f.calls.length).toBe(before); // polling is read-only

    const review = (await gen.next()).value as Extract<StepResult, { kind: "NEEDS_HUMAN" }>;
    expect(review.reason).toBe("FINAL_REVIEW");
    f.setUrl("http://f/submitted");
    expect(await review.isResolved(f.page)).toBe(true);
    expect((await gen.next()).value).toEqual({ kind: "SUBMITTED" });
  });

  it("throws on an unrecognized page", async () => {
    const f = fakePage({}, {});
    const gen = stubFiller.run({ page: f.page, jobUrl: "http://f/x", signal: new AbortController().signal, profile });
    await expect(gen.next()).rejects.toThrow(/unrecognized/);
  });

  it("stops when aborted", async () => {
    const f = fakePage(site, {});
    const ac = new AbortController();
    ac.abort();
    const gen = stubFiller.run({ page: f.page, jobUrl: "http://f/job/basic", signal: ac.signal, profile });
    await expect(gen.next()).rejects.toThrow();
  });
});
