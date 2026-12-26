import { describe, expect, it, vi } from "vitest";
import type { AiContext } from "@/domain/ai-answer";
import type { FillReportEntry } from "@/domain/fill-report";
import { buildVerifyFields, parseVerdict } from "@/domain/verify-form";
import type { AiSession, AskResult } from "../ai/session";
import { captureScreenshot, MAX_SCREENSHOT_BYTES } from "./auto-submit";
import { AshbySubmitActor, GenericSubmitActor, GreenhouseSubmitActor, LeverSubmitActor } from "./submit-actors";
import type { LocatorLike, PageLike } from "./types";
import { verifyForm } from "./verify-form";

/** The in-page scan is tested on a real DOM in submit-actors.browser.test.ts; here it is stubbed. */
function scanned(scan: () => Array<Record<string, unknown>>, url = "https://careers.example.com/apply") {
  const click = vi.fn(async () => {});
  const selectors: string[] = [];
  const page = {
    url: () => url,
    evaluate: async (fn: { name: string }) =>
      fn.name === "scanSubmitButtons"
        ? {
            hasApp: true,
            buttons: scan().map((b, i) => ({
              selector: `[data-applyos-submit="s${i}"]`, text: "Submit application", aria: "", full: "", submits: true,
              visible: true, disabled: false, scope: "app", after: true, form: 1, excluded: false, ...b,
            })),
          }
        : undefined,
    locator: (selector: string) => {
      selectors.push(selector);
      return { click } as unknown as LocatorLike;
    },
  } as unknown as PageLike;
  return { page, click, selectors };
}

describe.each([
  ["greenhouse", GreenhouseSubmitActor],
  ["ashby", AshbySubmitActor],
  ["lever", LeverSubmitActor],
  ["generic", GenericSubmitActor],
] as const)("%s SubmitActor", (_name, Actor) => {
  it("clicks the one matching button, once", async () => {
    const f = scanned(() => [{ text: "Upload File" }, {}]);
    const control = await new Actor(f.page).locate();
    expect(f.click).not.toHaveBeenCalled();
    await control.press();
    await expect(control.press()).rejects.toMatchObject({ code: "REFUSED" });
    expect(f.click).toHaveBeenCalledTimes(1);
    expect(f.selectors).toEqual(['[data-applyos-submit="s1"]']);
  });

  it.each([
    ["none", [{ text: "Upload File" }]],
    ["many", [{}, { form: 2 }]],
    ["disabled", [{ disabled: true }]],
  ])("refuses with why=%s", async (why, buttons) => {
    const f = scanned(() => buttons);
    await expect(new Actor(f.page).locate()).rejects.toMatchObject({ code: "REFUSED", why });
    expect(f.click).not.toHaveBeenCalled();
  });

  it("looks again right before the click", async () => {
    let gone = false;
    const f = scanned(() => (gone ? [] : [{}]));
    const control = await new Actor(f.page).locate();
    gone = true;
    await expect(control.press()).rejects.toMatchObject({ code: "REFUSED" });
    expect(f.click).not.toHaveBeenCalled();
  });

  it("waits a bounded time for a button that is not there yet", async () => {
    let reads = 0;
    const late = scanned(() => (++reads < 3 ? [] : [{}]));
    await expect(new Actor(late.page).locate({ waitMs: 1000, sleep: async () => {} })).resolves.toBeDefined();
    let tries = 0;
    const never = scanned(() => ((tries += 1), []));
    await expect(new Actor(never.page).locate({ waitMs: 1000, sleep: async () => {} })).rejects.toMatchObject({ why: "none" });
    expect(tries).toBe(5);
  });

  it.each(["https://www.linkedin.com/jobs/1", "https://www.indeed.com/viewjob"])("never on %s", async (url) => {
    await expect(new Actor(scanned(() => [{}], url).page).locate()).rejects.toMatchObject({ code: "REFUSED" });
  });
});

const entry = (over: Partial<FillReportEntry>): FillReportEntry => ({ label: "Name", kind: "text", required: true, outcome: "FILLED", source: "profile", ...over });
const context = { candidate: { name: "T" }, job: { company: "Acme", title: "Engineer", posting: "SECRET POSTING" } } as unknown as AiContext;

function session(result: AskResult | (() => Promise<AskResult>)) {
  const ask = vi.fn(async () => (typeof result === "function" ? result() : result));
  return { ai: { context, ask } as unknown as AiSession, ask };
}
const reply = (text: string): AskResult => ({ ok: true, text, provider: "groq" });
const live = new AbortController().signal;

describe("verifier", () => {
  const entries = [entry({ label: "School", value: "UNC" }), entry({ label: "Resume", kind: "file", value: "cv.pdf" })];

  it("sends neither self-ID, passwords nor contact details", () => {
    const fields = buildVerifyFields(
      [
        entry({ label: "Email", kind: "email", value: "t***@x.com" }),
        entry({ label: "Phone number", kind: "text", value: "***1234" }),
        entry({ label: "Gender", source: "eeo" }),
        entry({ label: "Password", kind: "password" }),
        entry({ label: "School", value: "UNC" }),
      ],
      [
        { label: "Email", kind: "email", required: true, filled: true, eeo: false, value: "real@x.com" },
        { label: "Phone number", kind: "text", required: true, filled: true, eeo: false, value: "910 555 1234" },
        { label: "Street address", kind: "text", required: false, filled: true, eeo: false, value: "1 Main St" },
        { label: "Veteran status", kind: "select", required: false, filled: true, eeo: false, value: "No" },
        { label: "Degree", kind: "select", required: true, filled: true, eeo: false, value: "Bachelor's" },
      ],
    );
    expect(fields).toEqual([
      { label: "Email", value: "[filled]" },
      { label: "Phone number", value: "[filled]" },
      { label: "School", value: "UNC" },
      { label: "Street address", value: "[filled]" },
      { label: "Degree", value: "Bachelor's" },
    ]);
  });

  it("passes only a clean verdict", async () => {
    const good = session(reply('{"ok":true,"problems":[]}'));
    expect(await verifyForm(good.ai, entries, [], live)).toEqual({ status: "passed" });
    expect(JSON.stringify(good.ask.mock.calls)).not.toContain("SECRET POSTING");
    expect(good.ask).toHaveBeenCalledWith("FAST", expect.anything(), expect.any(Number), live);
    const bad = session(reply('{"ok":false,"problems":[{"label":"School","issue":"wrong"},{"label":"made up","issue":"x"}]}'));
    expect(await verifyForm(bad.ai, entries, [], live)).toEqual({ status: "failed", labels: ["School"] });
    expect(parseVerdict('{"ok":true,"problems":[{"label":"School","issue":"x"}]}', [])).toEqual({ ok: false, labels: [] });
  });

  it.each<[string, AskResult | (() => Promise<AskResult>)]>([
    ["unreadable", reply("looks fine to me")],
    ["wrong shape", reply('{"ok":"yes"}')],
    ["timeout", { ok: false, code: "TIMEOUT", provider: "groq" }],
    ["out of budget", { ok: false, code: "CAP", provider: null }],
    ["a thrown error", async () => Promise.reject(new Error("boom"))],
  ])("is unavailable on %s", async (_case, result) => {
    expect(await verifyForm(session(result).ai, entries, [], live)).toEqual({ status: "unavailable" });
  });

  it("is unavailable without a model, or for a form too large to check whole", async () => {
    expect(await verifyForm(undefined, entries, [], live)).toEqual({ status: "unavailable" });
    const many = Array.from({ length: 151 }, (_, i) => entry({ label: `Question ${i}`, value: "a" }));
    expect(await verifyForm(session(reply('{"ok":true,"problems":[]}')).ai, many, [], live)).toEqual({ status: "unavailable" });
  });
});

describe("screenshots", () => {
  it("steps down until small enough, else gives up", async () => {
    const big = Buffer.alloc(MAX_SCREENSHOT_BYTES + 1);
    const screenshot = vi.fn().mockResolvedValueOnce(big).mockResolvedValueOnce(Buffer.from("ok"));
    expect(await captureScreenshot({ screenshot } as unknown as PageLike)).toEqual(Buffer.from("ok"));
    expect(await captureScreenshot({ screenshot: async () => big } as unknown as PageLike)).toBeNull();
    expect(await captureScreenshot({} as PageLike)).toBeNull();
  });
});
