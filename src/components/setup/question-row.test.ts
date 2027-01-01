import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { QuestionRow } from "./question-row";

vi.mock("@/app/setup/actions", () => ({ saveAnswerAction: vi.fn() }));

const entry = { id: "portfolioUrl", question: "Do you have a portfolio or website?", input: "url" as const };
const html = (over: object) => renderToStaticMarkup(createElement(QuestionRow, { entry, values: null, stopped: 0, ...over }));

describe("the portfolio question", () => {
  it("offers to say there is none, and the GitHub link only when there is one", () => {
    expect(html({})).toContain("I don&#x27;t have one");
    expect(html({})).not.toContain("Use my GitHub link");
    expect(html({ github: true })).toContain("Use my GitHub link");
  });

  it("shows a saved \"none\" as the answer, not as a link in the box", () => {
    const out = html({ values: ["I don't have one"], none: true });
    expect(out).toMatch(/aria-pressed="true"[^>]*>I don&#x27;t have one/);
    expect(out).not.toContain('value="I don&#x27;t have one"');
  });

  it("adds nothing to other questions", () => {
    expect(html({ entry: { ...entry, id: "linkedinUrl" } })).not.toContain("have one");
  });
});
