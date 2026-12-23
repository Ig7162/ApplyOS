import { describe, expect, it, vi } from "vitest";
import type { AiContext } from "@/domain/ai-answer";
import type { FillReportEntry } from "@/domain/fill-report";
import { buildVerifyFields, parseVerdict } from "@/domain/verify-form";
import type { AiSession, AskResult } from "../ai/session";
import { AshbySubmitActor } from "./ashby/actions";
import { captureScreenshot, MAX_SCREENSHOT_BYTES } from "./auto-submit";
import { GenericSubmitActor } from "./generic/actions";
import { GreenhouseSubmitActor } from "./greenhouse/actions";
import { LeverSubmitActor } from "./lever/actions";
import type { LocatorLike, PageLike } from "./types";
import { verifyForm } from "./verify-form";

/** Buttons of one selector: text, and whether disabled. Records clicks. */
function buttonPage(buttons: Array<{ text: string; disabled?: boolean }>) {
  const clicks: string[] = [];
  const one = (i: number) =>
    ({
      allTextContents: async () => [buttons[i]?.text ?? ""],
      getAttribute: async (name: string) => (name === "disabled" && buttons[i]?.disabled ? "" : null),
      click: async () => void clicks.push(buttons[i]?.text ?? ""),
    }) as unknown as LocatorLike;
  const selectors: string[] = [];
  const page = {
    locator: (selector: string) => {
      selectors.push(selector);
      return { count: async () => buttons.length, nth: one } as unknown as LocatorLike;
    },
  } as unknown as PageLike;
  return { page, clicks, selectors };
}

describe.each([
  ["greenhouse", GreenhouseSubmitActor, "Submit application"],
  ["ashby", AshbySubmitActor, "Submit Application"],
  ["lever", LeverSubmitActor, "Submit application"],
] as const)("%s SubmitActor", (_name, Actor, text) => {
  it("clicks the one matching control, once", async () => {
    const f = buttonPage([{ text: "Upload File" }, { text: `  ${text} ` }, { text: "Accept" }]);
    const control = await new Actor(f.page).locate();
    expect(f.clicks).toEqual([]);
    await control.press();
    await expect(control.press()).rejects.toMatchObject({ code: "REFUSED" });
    expect(f.clicks).toHaveLength(1);
  });

  it.each([
    ["none", [{ text: "Upload File" }]],
    ["two", [{ text }, { text }]],
    ["disabled", [{ text, disabled: true }]],
  ])("refuses %s", async (_case, buttons) => {
    const f = buttonPage(buttons);
    await expect(new Actor(f.page).locate()).rejects.toMatchObject({ code: "REFUSED" });
    expect(f.clicks).toEqual([]);
  });
});

it("greenhouse only looks inside the application form", async () => {
  const f = buttonPage([{ text: "Submit" }]);
  await new GreenhouseSubmitActor(f.page).locate();
  expect(f.selectors[0]?.split(", ").every((s) => /application.form button\[type="submit"\]$/.test(s))).toBe(true);
});

describe("generic SubmitActor", () => {
  const control = (over: Record<string, unknown>) => ({
    aid: "g1", selector: '[data-applyos-aid="g1"]', role: "button", text: "Submit application", type: "submit",
    href: null, region: "main", section: "", inForm: true, disabled: false, ...over,
  });
  function scanned(controls: unknown[], url = "https://careers.example.com/apply") {
    const click = vi.fn(async () => {});
    const page = {
      url: () => url,
      evaluate: async (fn: { name: string }) => {
        if (fn.name === "scanPage") return { fields: [], controls, errors: [], cookieBanner: false, reviewPage: true, iframes: [], password: false, captcha: false };
        if (fn.name === "inspectTarget") {
          return { found: true, tag: "button", type: "submit", text: "Submit application", inLink: false, buttonType: "", combo: false, option: false, toggle: false, editable: false, pressed: false, value: "" };
        }
        return undefined;
      },
      locator: () => ({ click }) as unknown as LocatorLike,
    } as unknown as PageLike;
    return { page, click };
  }

  it("clicks the single visible submit control", async () => {
    const f = scanned([control({}), control({ aid: "g2", text: "Back", type: "button" })]);
    await (await new GenericSubmitActor(f.page).locate()).press();
    expect(f.click).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["none", [control({ text: "Sign up" })]],
    ["two", [control({}), control({ aid: "g2", text: "Apply" })]],
    ["only in the header", [control({ region: "chrome" })]],
    ["a link", [control({ role: "link", href: "https://x.example.com" })]],
  ])("refuses %s", async (_case, controls) => {
    await expect(new GenericSubmitActor(scanned(controls).page).locate()).rejects.toMatchObject({ code: "REFUSED" });
  });

  it.each(["https://www.linkedin.com/jobs/1", "https://www.indeed.com/viewjob"])("never on %s", async (url) => {
    await expect(new GenericSubmitActor(scanned([control({})], url).page).locate()).rejects.toMatchObject({ code: "REFUSED" });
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
