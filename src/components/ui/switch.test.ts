import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Switch } from "./switch";

const render = (props: Partial<Parameters<typeof Switch>[0]> = {}) =>
  renderToStaticMarkup(createElement(Switch, { label: "Tailored resumes", name: "tailorResume", ...props }));

describe("Switch", () => {
  it("is a named checkbox with role=switch, so its form posts it unchanged", () => {
    const html = render({ defaultChecked: true });
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('role="switch"');
    expect(html).toContain('name="tailorResume"');
    expect(html).toContain('checked=""');
    // Native checked state is the accessible state: a static aria-checked would go stale.
    expect(html).not.toContain("aria-checked");
  });

  it("is labelled, and described when there is a description", () => {
    const html = render({ description: "You approve each one." });
    const id = /<input id="([^"]+)"/.exec(html)?.[1];
    expect(html).toContain(`for="${id}"`);
    expect(html).toContain(`aria-describedby="${id}-description"`);
    expect(html).toContain(`id="${id}-description"`);
    expect(render()).not.toContain("aria-describedby");
  });
});
