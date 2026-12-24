import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FeatureCard, linksTo } from "./feature-card";
import { MoreList, splitList } from "./more-list";
import { TagRow } from "./tag-row";

describe("FeatureCard", () => {
  const card = (props: Partial<Parameters<typeof FeatureCard>[0]> = {}) =>
    renderToStaticMarkup(createElement(FeatureCard, { title: "Company brief", status: "Not run yet", ...props }, "body"));

  it("shows title and status in the summary of a closed card, keeping the content mounted", () => {
    const html = card({ collapsible: true });
    expect(html).toMatch(/<summary.*Company brief.*Not run yet.*<\/summary>.*body/);
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(card({ collapsible: true, defaultOpen: true })).toMatch(/<details[^>]* open/);
  });

  it("has no disclosure when not collapsible", () => expect(card()).not.toContain("<details"));

  it("knows a link to its own anchor", () => {
    const here = "https://app.test/applications/1/live";
    expect(linksTo("/applications/1/live#tailored-resume", "tailored-resume", here)).toBe(true);
    expect(linksTo("/applications/2/live#tailored-resume", "tailored-resume", here)).toBe(false);
    expect(linksTo("#upcoming", "tailored-resume", here)).toBe(false);
  });
});

describe("lists and tags", () => {
  it("hides only a tail worth hiding", () => {
    expect(splitList([1, 2, 3, 4, 5, 6])).toEqual([[1, 2, 3, 4, 5, 6], []]);
    expect(splitList([1, 2, 3, 4, 5, 6, 7])).toEqual([[1, 2, 3, 4, 5], [6, 7]]);
    const items = Array.from({ length: 8 }, (_, i) => createElement("li", { key: i }, `row ${i}`));
    const html = renderToStaticMarkup(createElement(MoreList, { items }));
    expect(html).toContain("Show 3 more");
    expect(html).toContain("row 7");
  });

  it("keeps two tags inline and names the rest", () => {
    const tag = (label: string) => ({ key: label, label, node: createElement("b", null, label) });
    const html = renderToStaticMarkup(createElement(TagRow, { tags: [tag("Closing soon"), false, tag("New"), tag("Startup"), tag("SimplifyJobs")] }));
    expect(html).toContain('title="Startup, SimplifyJobs"');
    expect(html.indexOf("<b>New</b>")).toBeLessThan(html.indexOf("<details"));
    expect(html.indexOf("<b>Startup</b>")).toBeGreaterThan(html.indexOf("<details"));
  });
});
