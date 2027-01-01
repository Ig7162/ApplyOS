import { describe, expect, it } from "vitest";
import { commonAnswersSchema, EMPTY_SETUP_FACTS, resumeDataSchema } from "@/db/types";
import { reportEntry, type FillReportEntry } from "./fill-report";
import { dependsOnForm } from "./handoff-groups";
import type { SaveSources } from "./profile-save";
import { buildDeck, cardCompanies, cardReach, deckBannerText, factPost, memberValues, REJECTED_NOTE, reportItems, xrayItems, type DeckApp } from "./question-deck";
import type { XrayQuestion } from "./xray";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Jane Doe", email: "jane@example.com", location: { country: "US" } },
  work: [],
  education: [{ institution: "State University", endDate: "2024-05" }],
});
const sources: SaveSources = { resume, common: commonAnswersSchema.parse({}), preferences: {}, facts: EMPTY_SETUP_FACTS, private: { clearanceLevel: null } };
const open = (label: string, kind = "text", options?: string[], required = true): FillReportEntry =>
  reportEntry({ label, kind, required, outcome: "NEEDS_YOU", source: "none", ...(options ? { options } : {}) });

const app = (id: string, minute: number, entries: FillReportEntry[], extra: Partial<DeckApp> = {}, o: Parameters<typeof reportItems>[1] = { prepared: true, sources }): DeckApp => ({
  applicationId: id, company: `Co ${id}`, role: "Engineer", jobUrl: `https://jobs.example.com/${id}`, mode: o.prepared ? "prepared" : "waiting",
  since: new Date(2026, 0, 1, 0, minute), urgency: null, fit: null, stuck: false, wall: null,
  items: reportItems(entries, o).items, ...extra,
});

describe("merging", () => {
  it("asks each question once, across wordings' case and kind family", () => {
    const deck = buildDeck([app("a", 1, [open("Preferred team?")]), app("b", 2, [open("Preferred  Team", "textarea")])]);
    expect(deck.cards).toMatchObject([{ type: "answer", jobs: 2, finishes: 2, companies: ["Co a", "Co b"] }]);
    expect(deck).toMatchObject({ questions: 1, finishable: 2, waitingJobs: 2 });
  });

  it("never merges employer-specific, follow-up or why questions", () => {
    for (const label of ["Why do you want to work here?", "If yes, please explain", "Have you previously worked here?"]) {
      expect(dependsOnForm(label.toLowerCase().replace(/[^a-z ]/g, ""), "textarea")).toBe(true);
    }
    const why = () => open("Why do you want to work here?", "textarea");
    const deck = buildDeck([app("a", 1, [why()]), app("b", 2, [why()])]);
    expect(deck.cards).toHaveLength(2);
    expect(deck.cards.every((c) => c.jobs === 1)).toBe(true);
  });

  it("asks one fact for different wordings, only while nothing is saved", () => {
    const deck = buildDeck([app("a", 1, [open("GPA")]), app("b", 2, [open("What is your cumulative GPA?")])]);
    expect(deck.cards).toMatchObject([{ type: "fact", title: "Your GPA", jobs: 2, finishes: 2 }]);
    expect(deck.cards[0]!.wordings).toEqual(["GPA", "What is your cumulative GPA?"]);

    const saved: SaveSources = { ...sources, resume: { ...resume, education: [{ ...resume.education[0]!, gpa: "3.5" }] } };
    const o = { prepared: true, sources: saved };
    expect(buildDeck([app("a", 1, [open("GPA")], {}, o), app("b", 2, [open("What is your cumulative GPA?")], {}, o)]).cards.map((c) => c.type)).toEqual(["answer", "answer"]);
  });

  it("checks a fact's value", () => {
    const [gpa] = buildDeck([app("a", 1, [open("GPA")])]).cards;
    expect(factPost(gpa!.fact!, "3.71")).toBe("3.71");
    expect(factPost(gpa!.fact!, "great")).toBeNull();
  });
});

describe("one interview", () => {
  const YN = ["Yes", "No"];

  it("asks a rating, an industry and a start month once, whatever the wording", () => {
    const deck = buildDeck([
      app("a", 1, [open("How would you rate your Python skills on a scale of 1 to 5?", "select", ["1", "2", "3", "4", "5"])]),
      app("b", 2, [open("Rate your proficiency in Python (1 = beginner, 5 = expert)", "select", ["1 - Beginner", "2", "3", "4", "5 - Expert"])]),
      app("c", 3, [open("Will you be available to begin full-time employment in September 2027?*", "radio", YN)]),
      app("d", 4, [open("Can you start full time in September 2027?", "select", YN)]),
    ]);
    expect(deck.cards).toMatchObject([
      { type: "fact", title: "How do you rate your Python, from 1 to 5?", options: ["1", "2", "3", "4", "5"], jobs: 2, finishes: 2, scope: "later" },
      { type: "fact", title: "Can you start full time in September 2027?", options: YN, jobs: 2, finishes: 2, scope: "later" },
    ]);
    expect(factPost(deck.cards[0]!.fact!, "5")).toBe("5");
    expect(factPost(deck.cards[0]!.fact!, "6")).toBeNull();
    expect(factPost(deck.cards[1]!.fact!, "Yes")).toBe("yes");
  });

  it("never merges a question that one of the answers would not settle", () => {
    const deck = buildDeck([
      app("a", 1, [open("Have you led a project?", "radio", YN)]),
      app("b", 2, [open("Have you led a software project?", "radio", YN)]),
      app("c", 3, [open("Do you have pharma experience?", "radio", YN)]),
      app("d", 4, [open("Have you worked in the pharmaceutical industry?", "radio", YN)]),
      app("e", 5, [open("On a scale of 1-10, how would you rate your Python skills?")]),
      app("f", 6, [open("On a scale of 1-5, how would you rate your Python skills?")]),
    ]);
    expect(deck.cards).toHaveLength(6);
    expect(deck.cards.every((c) => c.jobs === 1)).toBe(true);
    // A form whose own list cannot say the answer is asked with that list.
    const odd = buildDeck([app("a", 1, [open("Have you led a project?", "select", ["Several", "One", "None"])])]);
    expect(odd.cards).toMatchObject([{ type: "answer", options: ["Several", "One", "None"] }]);
  });

  it("lets the user rate themselves on any other scale, for the forms that ask just that", () => {
    const deck = buildDeck([app("a", 1, [open("On a scale of 1-10, how would you rate your Python skills?")])]);
    expect(deck.cards).toMatchObject([{ type: "answer", input: "text", scope: "later" }]);
  });

  it("merges wordings that differ only in the words around the question, with the same choices", () => {
    const team = (label: string, options: string[]) => open(label, "select", options);
    const deck = buildDeck([
      app("a", 1, [team("Please select your preferred team", ["Web", "Infra"])]),
      app("b", 2, [team("Preferred team (select one)", ["Infra", "Web"])]),
      app("c", 3, [team("What is your preferred team?", ["Web", "Data"])]),
      app("d", 4, [team("Preferred team lead", ["Web", "Infra"])]),
    ]);
    expect(deck.cards.map((c) => c.members.map((m) => m.applicationId))).toEqual([["a", "b"], ["c"], ["d"]]);
  });

  it("keeps what belongs to one job apart, after what is reused", () => {
    const deck = buildDeck([
      app("a", 1, [open("Have you applied to Initech before?", "radio", YN)]),
      app("b", 2, [open("Do you meet the minimum qualifications?", "radio", YN)]),
      app("c", 3, [open("Do you meet the minimum qualifications?", "radio", YN), open("Preferred team"), open("Signature")]),
      app("d", 4, [open("Can you commute to Golden, CO?", "radio", YN)]),
    ]);
    expect(deck.cards.map((c) => [c.title, c.scope, c.jobs])).toEqual([
      ["Preferred team", "later", 1],
      ["Have you applied to Initech before?", "job", 1],
      ["Do you meet the minimum qualifications?", "job", 1],
      ["Can you commute to Golden, CO?", "job", 1],
      ["Do you meet the minimum qualifications?", "job", 1],
      ["Signature", "job", 1],
    ]);
  });
});

describe("options that differ", () => {
  const team = (options: string[]) => open("Team", "select", options);

  it("offers what every form has", () => {
    const [card] = buildDeck([app("a", 1, [team(["Web", "Infra", "Data"])]), app("b", 2, [team(["infra.", "web"])])]).cards;
    expect(card).toMatchObject({ input: "select", options: ["Web", "Infra"], mixed: false, finishes: 2 });
  });

  it("asks with every choice when none is shared, and leaves a form that cannot take it open", () => {
    const deck = buildDeck([app("a", 1, [team(["Web"])]), app("b", 2, [team(["Data"])])]);
    expect(deck.cards).toMatchObject([{ input: "select", options: ["Web", "Data"], mixed: true, finishes: 0, jobs: 2 }]);
    const [a, b] = deck.cards[0]!.members;
    expect(memberValues(a!.item, ["Web"])).toEqual(["Web"]);
    expect(memberValues(b!.item, ["Web"])).toBeNull();
  });

  it("lets the deterministic matcher map a yes into a form's own sentence", () => {
    expect(memberValues({ fix: { input: "select", options: ["Yes, I can", "No, I cannot"] } }, ["Yes"])).toEqual(["Yes, I can"]);
  });
});

describe("what is in the deck", () => {
  it("leaves out optional, filled, saved and self-identification questions", () => {
    const found = reportItems(
      [
        open("Gender", "select", ["A"]), open("Password", "password"), open("Optional", "text", undefined, false),
        { ...open("Saved one"), fix: { state: "SAVED", at: new Date().toISOString() } },
        reportEntry({ label: "Done", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "x" }),
      ],
      { prepared: true, sources },
    );
    expect(found.items).toEqual([]);
    expect(found.hidden).toBe(true);
  });

  it("keeps a lone consent box per form, and the form-only questions last", () => {
    const consent = () => open("I certify that the information above is accurate", "checkbox");
    const deck = buildDeck([app("a", 1, [consent(), open("Signature")]), app("b", 2, [consent()])]);
    expect(deck.cards.map((c) => c.type)).toEqual(["consent", "consent", "form"]);
    // b has only its box left; a also needs the form.
    expect(deck.cards[0]!.members[0]!.applicationId).toBe("b");
    expect(deck).toMatchObject({ questions: 2, finishable: 1 });
    expect(deck.cards[2]!.why).toBeTruthy();
  });

  it("reopens a refused answer for that job only", () => {
    const deck = buildDeck([
      app("a", 1, [open("Preferred team")], { stuck: true }, { prepared: true, sources, refused: ["Preferred team"] }),
      app("b", 2, [open("Preferred team")]),
    ]);
    expect(deck.cards).toHaveLength(2);
    expect(deck.cards.find((c) => c.note === REJECTED_NOTE)?.members.map((m) => m.applicationId)).toEqual(["a"]);
  });

  it("shows the run's own note on a refused answer", () => {
    const note = "Your profile says Bachelor's. Which one is it?";
    const [item] = reportItems([{ ...open("Degree"), note }], { prepared: true, sources, refused: ["Degree"] }).items;
    expect(item).toMatchObject({ again: true, note });
  });

  it("takes a read-ahead form's open questions and nothing answered", () => {
    const q = (label: string, extra: Partial<XrayQuestion> = {}): XrayQuestion => ({ label, kind: "text", required: true, options: [], page: null, seen: "now", eeo: false, ...extra });
    const items = xrayItems(
      [
        { question: q("Preferred team"), status: { status: "ask", scope: "any" } },
        { question: q("Known"), status: { status: "ready" } },
        { question: q("Gender", { eeo: true }), status: { status: "yours", reason: "Self-identification" } },
        { question: q("Signature"), status: { status: "yours", reason: "Only you can sign." } },
      ] as never,
      sources,
    );
    expect(items.map((i) => [i.label, i.type])).toEqual([["Preferred team", "answer"], ["Signature", "form"]]);
    const deck = buildDeck([{ ...app("q", 1, []), mode: "queued", items: items.slice(0, 1) }, app("p", 2, [open("Preferred team")])]);
    expect(deck.cards).toMatchObject([{ jobs: 2, finishes: 2 }]);
  });
});

describe("order and wording", () => {
  it("puts what finishes most first, then what is in most jobs, then closing soon, then fit", () => {
    const deck = buildDeck([
      app("a", 1, [open("Shared"), open("Other one")]),
      app("b", 2, [open("Shared"), open("Other one")]),
      app("c", 3, [open("Shared"), open("Other one")]),
      app("d", 4, [open("Last one for d")]),
      app("e", 5, [open("Soon"), open("Second")], { urgency: 90 }),
      app("f", 6, [open("Fit"), open("Second f")], { fit: 90 }),
    ]);
    expect(deck.cards.map((c) => c.title).slice(0, 4)).toEqual(["Last one for d", "Other one", "Shared", "Second"]);
    expect(deck.cards.map((c) => c.title).indexOf("Soon")).toBeLessThan(deck.cards.map((c) => c.title).indexOf("Fit"));
  });

  it("groups walls by site and never counts a walled job as finishing", () => {
    const deck = buildDeck([app("a", 1, [open("Team")], { stuck: true, wall: "The site needs you to sign in." })]);
    expect(deck.finishable).toBe(0);
    expect(deck.cards[0]!.finishes).toBe(0);
    expect(deck.walls).toMatchObject([{ site: "jobs.example.com", jobs: [{ applicationId: "a" }] }]);
  });

  it("says how far a card reaches", () => {
    expect(cardReach({ finishes: 1, jobs: 3, companies: ["Broadcom", "Adobe", "Shield AI"] })).toEqual({
      reach: "Finishes 1 job: Broadcom",
      also: "2 other jobs also ask it: Adobe, Shield AI",
    });
    expect(cardReach({ finishes: 2, jobs: 2, companies: ["A", "B"] })).toEqual({ reach: "Finishes 2 jobs: A, B" });
    expect(cardReach({ finishes: 0, jobs: 1, companies: ["A"] })).toEqual({ reach: "In 1 job: A" });
    expect(cardReach({ finishes: 1, jobs: 2, companies: ["A", "A"] })).toEqual({ reach: "Finishes 1 job: A", also: "1 other job also asks it: A" });
    expect(cardReach({ finishes: 2, jobs: 2, companies: ["A", "A"] })).toEqual({ reach: "Finishes 2 jobs: A (2 jobs)" });
    expect(cardCompanies(["A", "B", "C", "D", "E"])).toBe("A, B, C + 2 more");
    expect(deckBannerText({ questions: 5, finishable: 3, waitingJobs: 4 })).toBe("5 questions would finish 3 jobs");
    expect(deckBannerText({ questions: 1, finishable: 0, waitingJobs: 2 })).toBe("1 question waiting in 2 jobs");
  });
});
