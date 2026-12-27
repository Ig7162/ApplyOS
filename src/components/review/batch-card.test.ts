import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BatchCard } from "@/db/batch-review";
import { reportEntry } from "@/domain/fill-report";
import { BatchCardBody } from "./batch-card";

vi.mock("@/app/applications/[id]/live/wrong-actions", () => ({}));
vi.mock("@/app/applications/[id]/live/inline-fix-actions", () => ({}));
vi.mock("@/app/applications/[id]/live/save-profile-actions", () => ({}));
vi.mock("@/app/review/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));

const card: BatchCard = {
  id: "00000000-0000-4000-8000-000000000001", kind: "waiting", company: "Acme", role: "Engineer", since: new Date(),
  ats: null, fit: null, tailored: null, detail: null, prepared: null, postingClosed: false,
  report: {
    readable: true, valuesStored: true, attempt: 0, counts: { filled: 1, ai: 0, needsYou: 0, skipped: 0 },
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
});
