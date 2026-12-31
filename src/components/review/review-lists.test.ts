import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewLists } from "./review-lists";

describe("the Queued list", () => {
  it("says a held job is not ready and why, instead of its form line", () => {
    const html = renderToStaticMarkup(
      createElement(ReviewLists, {
        queue: { awaiting: [], running: [], queued: [{ id: "a", company: "Acme", role: "Engineer" }] },
        details: new Map(),
        now: new Date(),
        saved: 0,
        formLines: new Map([["a", "Waiting to read the form"]]),
        notReady: new Map([["a", "This site blocks automated browsers."]]),
      }),
    );
    expect(html).toContain("Not ready yet");
    expect(html).toContain("This site blocks automated browsers.");
    expect(html).not.toContain("Waiting to read the form");
  });
});
