import { beforeAll, describe, expect, it } from "vitest";
import { ANSWERS, RESUME } from "./candidate";
import { bySite, judge, PRACTICE_FORMS, scoreAll, scoreDetails, type FormScore } from "./score";
import { must } from "./types";

/** Forms on which something had to be left to the candidate. May go down; a filler change must not push it up. */
const ASKS_AT_MOST = { greenhouse: 7, lever: 8, ashby: 3 } as const;

describe("the practice forms", () => {
  let scores: FormScore[] = [];
  beforeAll(async () => {
    scores = await scoreAll();
  }, 60_000);

  it("are filled with no wrong answer and no required miss", () => {
    expect(scoreDetails(scores)).toEqual([]);
  });

  it("all finish, asking no more often than before", () => {
    for (const site of bySite(scores)) {
      expect(site.stuck, site.site).toBe(0);
      expect(site.asks, site.site).toBeLessThanOrEqual(ASKS_AT_MOST[site.site]);
    }
  });
});

describe("what a practice form may hold", () => {
  it("is a public question, never a contact detail", () => {
    const own = [RESUME.basics.email, RESUME.basics.phone ?? "", ...(RESUME.basics.links ?? []).map((l) => l.url)];
    for (const form of PRACTICE_FORMS) {
      for (const q of form.questions) {
        const words = [q.label, q.help ?? "", ...(q.options ?? []), ...(q.want ?? []), ...(q.ok ?? [])].filter((w) => !own.includes(w)).join(" ");
        expect(words, `${form.company}: ${q.label}`).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|https?:|www\.|\b\d{3}[-. ]\d{3}[-. ]\d{4}\b/);
      }
    }
  });

  it("says for every question what is right, or that it is the candidate's", () => {
    for (const form of PRACTICE_FORMS) {
      for (const q of form.questions) expect(Boolean(q.want) !== Boolean(q.yours), `${form.company}: ${q.label}`).toBe(true);
    }
  });

  it("belongs to a made-up candidate", () => {
    expect(ANSWERS.fullName).toBe("Zelda Quimby");
    expect(RESUME.basics.email).toMatch(/\.test$/);
  });
});

describe("judge", () => {
  const q = must("text", "City", { want: ["Raleigh"] });
  it("tells right, wrong, missed and the user's apart", () => {
    expect([judge(q, ["Raleigh"]), judge(q, ["Durham"]), judge(q, []), judge(must("text", "Why?", { yours: "fact" }), []), judge(must("text", "Why?", { yours: "fact" }), ["Because"])]).toEqual(["right", "wrong", "missed", "yours", "wrong"]);
  });
});
