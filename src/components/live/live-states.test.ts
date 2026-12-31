import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { buildReportView, type FillReportEntry } from "@/domain/fill-report";
import { LiveViewer } from "./live-viewer";
import { ReviewPanel } from "./review-panel";
import { RunStepsProvider } from "./run-steps";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));
vi.mock("@/app/applications/[id]/live/inline-fix-actions", () => ({ getInlineFixStateAction: vi.fn(), submitInlineFixAction: vi.fn() }));
vi.mock("@/app/applications/[id]/live/save-profile-actions", () => ({ saveToProfileAction: vi.fn() }));
vi.mock("@/app/applications/[id]/live/wrong-actions", () => ({ reportWrongAnswerAction: vi.fn(), peekSavedAnswerAction: vi.fn(), fixOtherAnswersAction: vi.fn() }));
vi.mock("@/app/applications/[id]/live/focus-actions", () => ({ focusFieldAction: vi.fn(), getFocusResultAction: vi.fn() }));
vi.mock("@/app/applications/[id]/ready/actions", () => ({ submitNowAction: vi.fn(), submitProgressAction: vi.fn() }));
vi.mock("@/app/applications/[id]/live/actions", () => ({ getLiveStatusAction: vi.fn(), issueViewerTokenAction: vi.fn(), sendRunSignalAction: vi.fn() }));

const viewer = (status: "RUNNING" | "AWAITING_HUMAN" | "SUBMITTED" | "FAILED", failureCode: string | null = null) =>
  renderToStaticMarkup(
    createElement(
      RunStepsProvider,
      { applicationId: "a", initial: [], snapshots: {}, live: false } as unknown as Parameters<typeof RunStepsProvider>[0],
      createElement(LiveViewer, { applicationId: "a", initial: { status, failureCode, humanActionReason: null, humanActionDetail: null } }),
    ),
  );

describe("live page run controls", () => {
  it("offers control, resume and cancel while waiting for the user", () => {
    const html = viewer("AWAITING_HUMAN");
    for (const text of ["Take control", "resume", "Cancel run"]) expect(html).toContain(text);
  });

  it("offers only cancel while running", () => {
    const html = viewer("RUNNING");
    expect(html).toContain("Cancel run");
    for (const text of ["Take control", "resume"]) expect(html).not.toContain(text);
  });

  it.each(["SUBMITTED", "FAILED"] as const)("hides them once %s", (status) => {
    const html = viewer(status, status === "FAILED" ? "RUNNER_LOST" : null);
    for (const text of ["Take control", "resume", "Cancel run", ">Watch<"]) expect(html).not.toContain(text);
    if (status === "FAILED") expect(html).toContain("The browser stopped unexpectedly");
  });
});

describe("live page while Submit is locked", () => {
  const locked = (humanActionReason: string) =>
    renderToStaticMarkup(
      createElement(
        RunStepsProvider,
        { applicationId: "a", initial: [], snapshots: {}, live: false } as unknown as Parameters<typeof RunStepsProvider>[0],
        createElement(LiveViewer, { applicationId: "a", initial: { status: "AWAITING_HUMAN", failureCode: null, humanActionReason, humanActionDetail: null, submitLocked: true, canSubmit: true } as never }),
      ),
    );
  it.each(["FINAL_REVIEW", "UNKNOWN_FIELD", "CAPTCHA"])("%s: says so and offers neither control nor Submit", (reason) => {
    const html = locked(reason);
    expect(html).toContain("Submit is locked for a test round");
    for (const text of ["Take control", "Review &amp; submit", ">Submit<"]) expect(html).not.toContain(text);
    expect(html).toContain("Cancel run");
  });
});

describe("review panel", () => {
  const entries: FillReportEntry[] = [{ label: "Portfolio", kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" }];
  const report = { readable: true, valuesStored: true, view: buildReportView(entries), counts: buildReportView(entries).counts };
  const panel = (submitted: boolean) =>
    renderToStaticMarkup(createElement(ReviewPanel, { report: report as never, awaiting: !submitted, submitted }));

  it("says what needs the user while the run is open", () => {
    expect(panel(false)).toContain("Needs you");
    expect(panel(false)).toContain("Updates every few seconds");
  });

  it("calls them left blank once submitted", () => {
    const html = panel(true);
    expect(html).toContain("Left blank");
    expect(html).not.toContain("Needs you");
    expect(html).not.toContain("need you");
    expect(html).not.toContain("needs you");
    expect(html).not.toContain("Updates every few seconds");
  });
});

describe("live page in demo mode", () => {
  const render = (demo: boolean) =>
    renderToStaticMarkup(
      createElement(
        RunStepsProvider,
        { applicationId: "a", initial: [], snapshots: {}, live: false } as unknown as Parameters<typeof RunStepsProvider>[0],
        createElement(LiveViewer, { applicationId: "a", demo, initial: { status: "RUNNING", failureCode: null, humanActionReason: null, humanActionDetail: null } }),
      ),
    );
  const selected = (html: string) => /id="tab-(\w+)" type="button" role="tab" aria-selected="true"/.exec(html)?.[1];
  const warning = "Demo mode: the live browser shows real data — use the Highlights view";

  it("opens on Highlights and warns over the live browser", () => {
    expect(selected(render(true))).toBe("theater");
    expect(render(true)).toContain(warning);
  });

  it("is unchanged when off", () => {
    expect(selected(render(false))).toBe("browser");
    expect(render(false)).not.toContain(warning);
  });
});
