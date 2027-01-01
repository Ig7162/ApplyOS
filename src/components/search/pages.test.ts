import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { matchPages, PAGES } from "./pages";
import { SearchBox, SearchTrigger } from "./search-box";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

describe("pages", () => {
  it("finds a page by any of its words, and offers a few with nothing typed", () => {
    expect(matchPages("today").map((p) => p.href)).toEqual(["/review"]);
    expect(matchPages("copy details").map((p) => p.href)).toEqual(["/my-details"]);
    expect(matchPages("")).toHaveLength(7);
    expect(new Set(PAGES.map((p) => p.title)).size).toBe(PAGES.length);
  });
});

describe("search box", () => {
  it("is a labelled dialog with a combobox over a listbox", () => {
    const out = renderToStaticMarkup(createElement(SearchBox));
    for (const part of ['role="combobox"', 'role="listbox"', 'aria-label="Search"', 'aria-activedescendant="search-hit-0"', 'aria-selected="true"']) expect(out).toContain(part);
    expect(renderToStaticMarkup(createElement(SearchTrigger, { className: "x", compact: true }))).toContain('aria-label="Search"');
  });
});
