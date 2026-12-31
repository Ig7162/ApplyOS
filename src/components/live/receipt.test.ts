import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildReportView, reportEntry } from "@/domain/fill-report";
import { ReviewPanel } from "./review-panel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/app/applications/[id]/live/inline-fix-actions", () => ({ getInlineFixStateAction: vi.fn(), submitInlineFixAction: vi.fn() }));
vi.mock("@/app/applications/[id]/live/save-profile-actions", () => ({ saveToProfileAction: vi.fn() }));
vi.mock("@/app/applications/[id]/live/wrong-actions", () => ({ reportWrongAnswerAction: vi.fn(), peekSavedAnswerAction: vi.fn(), fixOtherAnswersAction: vi.fn() }));

const report = {
  readable: true as const, valuesStored: true, savedAt: new Date(),
  view: buildReportView([
    reportEntry({ label: "School", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "UNCW" }),
    reportEntry({ label: "City", kind: "text", required: true, outcome: "FILLED", source: "page", value: "Raleigh", flag: "check", from: { site: { had: "Raleigh", mine: "Wilmington" } } }),
    reportEntry({ label: "Gender", kind: "select", required: false, outcome: "FILLED", source: "eeo", value: "Female" }),
  ]),
};
const html = (wrong: boolean) =>
  renderToStaticMarkup(createElement(ReviewPanel, { report, awaiting: false, ...(wrong ? { wrong: { applicationId: "a", open: false, prepared: false } } : {}) }));

describe("answer receipt", () => {
  it("shows each answer with where it came from, the ones to check first", () => {
    const out = html(false);
    expect(out.indexOf("Check these")).toBeLessThan(out.indexOf("Filled ("));
    expect(out).toContain("The site had Raleigh, your profile says Wilmington");
    expect(out).toContain("Your profile: School");
    expect(out).toContain("Your voluntary self-ID answers, not shown here");
    expect(out).not.toContain("Female");
    expect(out).not.toContain("This is wrong");
  });

  it("says what an AI essay is based on, and which words nothing backs", () => {
    const essay = (from: object) => ({ ...report, view: buildReportView([reportEntry({ label: "Why us?", kind: "textarea", required: true, outcome: "AI_DRAFT", source: "ai", value: "I led the migration.", from })]) });
    const show = (from: object) => renderToStaticMarkup(createElement(ReviewPanel, { report: essay(from), awaiting: false }));
    const out = show({ basis: { profile: ["Built CI at Ohanafy"], posting: ["Runs on Kubernetes"] }, vague: ["led the migration"] });
    expect(out).toContain("Based on your profile: Built CI at Ohanafy");
    expect(out).toContain("From the job post: Runs on Kubernetes");
    expect(out).toContain("Check that this is true: “led the migration”");
    expect(show({ basis: { profile: [], posting: [] } })).toMatch(/name anything in your profile/);
    expect(show({})).not.toContain("Based on");
  });

  it("offers 'This is wrong' only where the page asks for it (never in demo mode)", () => {
    expect(html(true)).toContain("This is wrong");
  });
});
