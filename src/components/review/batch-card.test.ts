import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BatchCard } from "@/db/batch-review";
import { reportEntry } from "@/domain/fill-report";
import { BatchCardBody } from "./batch-card";

vi.mock("@/app/applications/[id]/live/wrong-actions", () => ({}));
vi.mock("@/app/applications/[id]/live/inline-fix-actions", () => ({}));
vi.mock("@/app/applications/[id]/live/save-profile-actions", () => ({}));
vi.mock("@/app/applications/seen-action", () => ({ markSeenAction: vi.fn() }));
vi.mock("@/app/review/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const card: BatchCard = {
  id: "00000000-0000-4000-8000-000000000001", kind: "waiting", company: "Acme", role: "Engineer", since: new Date(),
  ats: null, fit: null, tailored: null, detail: null, prepared: null, postingClosed: false,
  report: {
    readable: true, valuesStored: true, savedAt: new Date("2026-12-29T12:00:00Z"), attempt: 0, counts: { filled: 1, ai: 0, needsYou: 0, skipped: 0 },
    view: { needsYou: [], ai: [], autoAck: [], skipped: [], counts: { filled: 1, ai: 0, needsYou: 0, skipped: 0 },
      filled: [reportEntry({ label: "Favorite team", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Core" })] },
  },
} as unknown as BatchCard;

const html = (demo: boolean) => renderToStaticMarkup(createElement(BatchCardBody, { card, now: new Date(), demo }));

describe("BatchCardBody", () => {
  it("offers This is wrong on an answer, but not in demo mode", () => {
    expect(html(false)).toContain("This is wrong");
    expect(html(true)).not.toContain("This is wrong");
  });

  const withFile = (tailored: boolean, status: BatchCard["tailored"], demo = false) => {
    const report = card.report as Extract<BatchCard["report"], { readable: true }>;
    const file = reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "Jane_Doe_Resume.pdf", from: { file: { tailored, key: "resumes/u/f.pdf", company: "Acme" } } });
    const shown = { ...card, tailored: status, report: { ...report, view: { ...report.view, filled: [file] } } };
    return renderToStaticMarkup(createElement(BatchCardBody, { card: shown, now: new Date(), demo }));
  };

  it("names the resume that went up, not the one that was approved", () => {
    expect(withFile(true, "APPROVED")).toContain("Tailored for Acme");
    const original = withFile(false, "APPROVED");
    expect(original).toContain("Your original");
    // An apostrophe is escaped in the markup.
    expect(original).toMatch(/You approved a tailored one, but it isn.{1,7}t on this form/);
    expect(original).toContain(`/api/applications/${card.id}/resume-file`);
    expect(original).not.toContain("resumes/u/f.pdf");
    expect(withFile(true, "APPROVED", true)).not.toContain("resume-file");
    expect(html(false)).toContain("none on this form");
  });

  it("lists what changed since the last look, or says nothing did", () => {
    const show = (changes: NonNullable<Parameters<typeof BatchCardBody>[0]["card"]["changes"]>) => renderToStaticMarkup(createElement(BatchCardBody, { card: { ...card, changes }, now: new Date() }));
    expect(show({ when: "Dec 29, 7:02 AM", changes: [], hidden: [] })).toContain("Unchanged since you last looked, Dec 29, 7:02 AM");
    const changed = show({ when: "Dec 29, 7:02 AM", changes: [{ label: "Salary", before: "50000", after: "60000" }], hidden: ["Gender"] });
    expect(changed).toContain("1 answer changed since you last looked");
    expect(changed).toContain("60000");
    expect(changed).toContain("Gender");
  });
});
