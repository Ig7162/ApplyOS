import { describe, expect, it } from "vitest";
import { parseTab, tabForKey } from "./tab-state";

const tabs = [{ id: "basics", label: "Basics" }, { id: "resume", label: "Resume" }, { id: "automation", label: "Automation" }];

describe("tab selection", () => {
  it("takes a known ?tab= and falls back to the first", () => {
    expect(parseTab("resume", tabs)).toBe("resume");
    expect(parseTab(null, tabs)).toBe("basics");
    expect(parseTab("nope", tabs)).toBe("basics");
  });

  it("moves with the arrow, Home and End keys, wrapping", () => {
    expect(tabForKey("ArrowRight", "automation", tabs)).toBe("basics");
    expect(tabForKey("ArrowLeft", "basics", tabs)).toBe("automation");
    expect(tabForKey("Home", "resume", tabs)).toBe("basics");
    expect(tabForKey("End", "basics", tabs)).toBe("automation");
    expect(tabForKey("Enter", "basics", tabs)).toBeNull();
  });
});

describe("old tab names", () => {
  it("opens the tab that took them over", () => {
    const merged = [{ id: "basics", label: "Basics" }, { id: "experience", label: "Experience", aliases: ["resume", "projects"] }];
    expect(parseTab("resume", merged)).toBe("experience");
    expect(parseTab("projects", merged)).toBe("experience");
  });
});
