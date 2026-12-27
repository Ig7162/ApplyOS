import { describe, expect, it } from "vitest";
import { recentWeeks, shareText } from "./insights";
import { placeTags } from "./job-tags";
import { countStages, pipelineStage } from "./pipeline";

describe("placeTags", () => {
  const tags = (location: string, remote: boolean | null = null, country: string | null = null) => placeTags({ location, remote, country });
  it("finds North Carolina and remote roles", () => {
    expect(tags("Raleigh, NC")).toEqual(["NC"]);
    expect(tags("Charlotte, North Carolina; Remote", null, "US")).toEqual(["NC", "Remote US"]);
    expect(tags("Anywhere", true)).toEqual(["Remote"]);
    expect(tags("Vancouver, BC")).toEqual([]);
    expect(tags("NCR, India")).toEqual([]);
  });
});

describe("pipeline", () => {
  it("never counts a prepared application as failed", () => {
    expect(pipelineStage({ status: "FAILED", failureCode: "PREPARED" })).toBe("prepared");
    expect(countStages([
      { status: "FAILED", failureCode: "PREPARED" },
      { status: "FAILED", failureCode: "CANCELLED" },
      { status: "AWAITING_HUMAN", failureCode: null },
    ])).toMatchObject({ prepared: 1, failed: 1, "needs-you": 1, queued: 0 });
  });
});

describe("insights helpers", () => {
  it("fills in empty weeks", () => {
    const weeks = recentWeeks([{ weekStart: "2026-12-14", started: 2, submitted: 1 }], new Date("2026-12-23T12:00:00Z"), 3);
    expect(weeks.map((w) => [w.weekStart, w.started])).toEqual([["2026-12-07", 0], ["2026-12-14", 2], ["2026-12-21", 0]]);
  });
  it("shares company names only when the summary holds them", () => {
    const base = { period: { from: null, to: null }, applications: 2, submitted: 1, medianMinutes: null, hoursSavedEstimate: 0.2, fieldsAutoPct: 90, estimateNote: "Estimate." };
    expect(shareText(base)).not.toContain("Submitted to");
    expect(shareText(base)).toContain("Estimated time saved: 0.2 hours");
    expect(shareText({ ...base, companies: ["Acme"] })).toContain("Submitted to: Acme");
  });
});
