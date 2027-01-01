import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeckCardView } from "@/lib/deck-view";
import { mergeCards, QuestionDeck } from "./question-deck";
import { QuestionList } from "./question-list";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/review/questions/actions", () => ({}));
vi.mock("@/app/applications/[id]/live/inline-fix-actions", () => ({}));
vi.mock("@/app/applications/[id]/live/save-profile-actions", () => ({}));

const card = (id: string, over: Partial<DeckCardView> = {}): DeckCardView => ({
  id, type: "answer", title: `Question ${id}`, input: "text", options: [], mixed: false, wordings: [], reach: "Finishes 3 jobs: A, B, C + 2 more", scope: "later", keeps: "Asked once. Kept for later forms too.", ...over,
});
const html = (cards: DeckCardView[], demo = false) => renderToStaticMarkup(createElement(QuestionDeck, { view: { cards, walls: [], finishing: 0, demo } }));

describe("the deck screen", () => {
  it("shows one question with its place, reach and ways on", () => {
    const out = html([card("a"), card("b")]);
    for (const text of ["1 of 2", "Question a", "Finishes 3 jobs: A, B, C + 2 more", "Not now", "Back", "Skip", ">Save<"]) expect(out).toContain(text);
    expect(out).not.toContain("Question b");
  });

  it("counts the questions as Review does, and what only the form can take apart", () => {
    const cards = [card("a"), card("b"), card("c", { type: "form", scope: "job", keeps: "For this job only." })];
    expect(html(cards)).toContain("1 of 2");
    expect(html([cards[2]!])).toContain("On the form: 1 of 1");
  });

  it("does not say it is kept anyway above a box that asks whether to keep it", () => {
    const out = html([card("a", { offer: { gap: false } })]);
    expect(out).toContain("Save this for next time?");
    expect(out).not.toContain("Asked once. Kept for later forms too.");
  });

  it("says Save and use for a fact, and is read only in demo mode", () => {
    expect(html([card("a", { type: "fact", title: "Your GPA" })])).toContain("Save and use");
    const demo = html([card("a", { offer: { gap: true } })], true);
    expect(demo).toContain("Answering is off in demo mode.");
    expect(demo).not.toContain("Save this for next time?");
    expect(demo).toMatch(/<input[^>]*disabled/);
  });

  it("shows a short list of choices as buttons and a long one as a menu", () => {
    const short = html([card("a", { type: "fact", input: "select", options: ["1", "2", "3", "4", "5"] })]);
    expect(short.match(/aria-pressed="false"/g)).toHaveLength(5);
    expect(short).toContain("Asked once. Kept for later forms too.");
    const long = html([card("a", { input: "select", options: Array.from({ length: 9 }, (_, i) => `Option ${i}`) })]);
    expect(long).toContain("<select");
    expect(long).not.toContain("aria-pressed");
  });

  it("lists what one answer settles apart from what belongs to one job", () => {
    const cards = [card("a"), card("b", { scope: "job", reach: "In 1 job: Initech" }), card("c", { type: "form", scope: "job" })];
    const out = renderToStaticMarkup(createElement(QuestionList, { cards, saved: (id: string) => id === "a", current: 1, onOpen: () => undefined }));
    const order = ["Answer once", "Question a", "✓ Saved", "For one job", "Question b", "Initech", "On the form itself", "Question c"].map((x) => out.indexOf(x));
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
  });

  it("offers the form for what only the form takes", () => {
    const out = html([card("a", { type: "form", why: "Only you can sign.", formHref: "/applications/x/live" })]);
    expect(out).toContain("Do this one on the form");
  });

  it("keeps the order being walked and puts new cards last", () => {
    expect(mergeCards([card("a"), card("b")], [card("c"), card("b", { reach: "In 1 job" })]).map((c) => [c.id, c.reach])).toEqual([
      ["a", "Finishes 3 jobs: A, B, C + 2 more"], ["b", "In 1 job"], ["c", "Finishes 3 jobs: A, B, C + 2 more"],
    ]);
  });
});

describe("one-tap suggestions", () => {
  it("shows saved answers as chips under a typed question, with no second filled button", () => {
    const out = html([card("a", { chips: ["Figma", "vim"] })]);
    expect(out).toContain("Saved before:");
    expect(out).toContain("Figma");
    expect(out.match(/bg-primary text-on-primary/g)).toHaveLength(1);
  });

  it("does not repeat a short list that is already buttons", () => {
    expect(html([card("a", { input: "select", options: ["Yes", "No"], chips: ["Yes"] })])).not.toContain("Saved before:");
  });
});
