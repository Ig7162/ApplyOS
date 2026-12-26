import { describe, expect, it } from "vitest";
import { bulletsWithoutMetric, profileCompleteness } from "./completeness";
import { errorTab } from "./profile-tabs";

describe("profile UI rules", () => {
  it("sends a server error to the tab that holds the field", () => {
    expect(errorTab("basics.email")).toBe("basics");
    expect(errorTab("work.0.startDate")).toBe("experience");
    expect(errorTab("education.1.gpa")).toBe("experience");
    expect(errorTab("common.pronouns")).toBe("answers");
    expect(errorTab("pref.noticePeriodDays")).toBe("answers");
  });

  it("is 0% with no saved profile", () => {
    const empty = profileCompleteness(null);
    expect(empty.percent).toBe(0);
    expect(empty.missing).toContain("Resume file");
  });

  it("counts bullets with neither a number nor an impact", () => {
    const bullets = [{ text: "Built a queue", impact: "" }, { text: "Cut CI by 40%", impact: "" }, { text: "Wrote tests", impact: "90% coverage" }];
    expect(bulletsWithoutMetric([{ bullets }])).toBe(1);
  });
});
