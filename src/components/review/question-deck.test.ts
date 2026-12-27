import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeckCardView } from "@/lib/deck-view";
import { mergeCards, QuestionDeck } from "./question-deck";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/app/review/questions/actions", () => ({}));
vi.mock("@/app/applications/[id]/live/inline-fix-actions", () => ({}));
vi.mock("@/app/applications/[id]/live/save-profile-actions", () => ({}));

const card = (id: string, over: Partial<DeckCardView> = {}): DeckCardView => ({
  id, type: "answer", title: `Question ${id}`, input: "text", options: [], mixed: false, wordings: [], reach: "Finishes 3 jobs", companies: "A, B, C + 2 more", ...over,
});
const html = (cards: DeckCardView[], demo = false) => renderToStaticMarkup(createElement(QuestionDeck, { view: { cards, walls: [], finishing: 0, demo } }));

describe("the deck screen", () => {
  it("shows one question with its place, reach and ways on", () => {
    const out = html([card("a"), card("b")]);
    for (const text of ["1 of 2", "Question a", "Finishes 3 jobs · A, B, C + 2 more", "Not now", "Back", "Skip", ">Save<"]) expect(out).toContain(text);
    expect(out).not.toContain("Question b");
  });

  it("says Save and use for a fact, and is read only in demo mode", () => {
    expect(html([card("a", { type: "fact", title: "Your GPA" })])).toContain("Save and use");
    const demo = html([card("a", { offer: { gap: true } })], true);
    expect(demo).toContain("Answering is off in demo mode.");
    expect(demo).not.toContain("Save this for next time?");
    expect(demo).toMatch(/<input[^>]*disabled/);
  });

  it("offers the form for what only the form takes", () => {
    const out = html([card("a", { type: "form", why: "Only you can sign.", formHref: "/applications/x/live" })]);
    expect(out).toContain("Do this one on the form");
  });

  it("keeps the order being walked and puts new cards last", () => {
    expect(mergeCards([card("a"), card("b")], [card("c"), card("b", { reach: "In 1 job" })]).map((c) => [c.id, c.reach])).toEqual([
      ["a", "Finishes 3 jobs"], ["b", "In 1 job"], ["c", "Finishes 3 jobs"],
    ]);
  });
});
