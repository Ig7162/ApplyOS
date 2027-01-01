import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagEmploymentAdd } from "./employment";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const ADD = '<button type="button" class="add-another-button">Add another</button>';
const form = (education: string, employment: string) =>
  `<form id="application-form"><div><input id="school--0">${education}</div><div class="employment">${employment}</div></form>`;
const JOB = '<div><input id="company-name-0"><input id="title-0"></div>';

describe.skipIf(!executablePath)("the employment section's Add another", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
    page = await browser.newPage();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function tagged(html: string): Promise<string[]> {
    await page.setContent(html);
    await page.evaluate("globalThis.__name = (f) => f");
    await page.evaluate(tagEmploymentAdd);
    return page.$$eval("[data-applyos-add]", (els) => els.map((e) => e.closest("div")!.className));
  }

  it("marks the employment one, never the education one", async () => {
    expect(await tagged(form(ADD, JOB + ADD))).toEqual(["employment"]);
    expect(await tagged(form(ADD, JOB + '<a href="#">+ Add Another Employment</a>'))).toEqual(["employment"]);
  });

  it("marks nothing when it is not clearly that control", async () => {
    expect(await tagged(form(ADD, JOB))).toEqual([]);
    expect(await tagged(form("", JOB + ADD + ADD))).toEqual([]);
    expect(await tagged(form("", JOB + "<button>Add another</button>"))).toEqual([]);
    expect(await tagged(form("", JOB + '<a href="/elsewhere">Add another</a>'))).toEqual([]);
    expect(await tagged(form("", JOB + '<button type="button">Add another document</button>'))).toEqual([]);
    expect(await tagged(form(ADD, ""))).toEqual([]);
  });
});
