import { describe, expect, it, vi } from "vitest";
import type { PageControl } from "../automation/generic/scan";
import type { PageLike } from "../automation/types";
import { lookOnly, LookOnlyError } from "./look-page";

const writes = ["fill", "click", "press", "pressSequentially", "selectOption", "check", "setInputFiles"] as const;

function fakePage() {
  const calls: string[] = [];
  const locator = (): Record<string, unknown> => {
    const l: Record<string, unknown> = { count: async () => 1, inputValue: async () => "", nth: () => locator(), locator: () => locator() };
    for (const w of writes) l[w] = async () => void calls.push(w);
    return l;
  };
  const page = {
    url: () => "https://careers.example.test/job",
    goto: vi.fn(async () => null),
    content: async () => "<html></html>",
    locator: () => locator(),
    waitForLoadState: async () => {},
    evaluate: vi.fn(async () => true),
    keyboard: { press: vi.fn() },
  };
  return { page: page as unknown as PageLike, raw: page, calls };
}

const context = { hasForm: false, entries: { education: 0, experience: 0 }, added: { education: 0, experience: 0 } };
const control = (text: string, over: Partial<PageControl> = {}): PageControl => ({
  aid: "c1", selector: '[data-applyos-aid="c1"]', role: "button", text, type: "button", href: null, region: "main", section: "", inForm: false, disabled: false, ...over,
});

describe("look-only page", () => {
  it("refuses every write, however the element is reached", async () => {
    const { page, calls } = fakePage();
    const look = lookOnly(page);
    for (const el of [look.page.locator("input"), look.page.locator("input").nth(0), look.page.locator("form").locator("button")]) {
      for (const w of writes) await expect((el as unknown as Record<string, () => Promise<unknown>>)[w]!()).rejects.toBeInstanceOf(LookOnlyError);
    }
    expect(calls).toEqual([]);
    expect(Object.keys(look.page).sort()).toEqual(["content", "evaluate", "goto", "locator", "url", "waitForLoadState"]);
  });

  it("runs only the known readers, and only goes to web addresses", async () => {
    const { page, raw } = fakePage();
    const look = lookOnly(page);
    await expect(look.page.evaluate(() => (globalThis as unknown as { document?: { forms: HTMLFormElement[] } }).document?.forms[0]?.submit(), undefined)).rejects.toBeInstanceOf(LookOnlyError);
    expect(raw.evaluate).not.toHaveBeenCalled();
    await expect(look.page.goto("javascript:document.forms[0].submit()")).rejects.toBeInstanceOf(LookOnlyError);
    expect(raw.goto).not.toHaveBeenCalled();
  });

  it("presses only the ways into a form", async () => {
    const { page, calls } = fakePage();
    const look = lookOnly(page);
    for (const text of ["Submit application", "Next", "Continue", "Save and continue", "Sign In", "Create Account", "Accept all", "Add", "Send", "Sign in with Google"]) {
      expect(await look.press(control(text), context), text).toBe(false);
    }
    expect(await look.press(control("Apply", { type: "submit", inForm: true }), context)).toBe(false);
    expect(await look.press(control("Apply"), { ...context, hasForm: true })).toBe(false);
    expect(await look.press(control("Apply", { selector: "button" }), context)).toBe(false);
    expect(calls).toEqual([]);
    expect(await look.press(control("Apply now"), context)).toBe(true);
    expect(await look.press(control("Reject all", { region: "cookie" }), context)).toBe(true);
    expect(calls).toEqual(["click", "click"]);
  });
});
