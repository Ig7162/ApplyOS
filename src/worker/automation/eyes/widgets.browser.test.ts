import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { knownText } from "@/domain/visual-check";
import { selfCheck, type Written } from "../self-check";
import type { PageLike } from "../types";
import { createEyes } from "./eyes";

/**
 * The widgets real job sites use, filled correctly: the picture check must find nothing and write nothing again. And
 * what it does when it does disagree. Imitation markup, no network; skipped without Chrome (set CHROME_PATH).
 */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const reactSelect = (id: string, label: string, multi = false) => `<div class="select__container"><label class="select__label" for="${id}">${label}</label>
<div class="select-shell"><div class="select__control" style="display:flex;border:1px solid #ccc;border-radius:4px;width:320px;min-height:38px">
<div class="select__value-container${multi ? " select__value-container--is-multi" : ""}" style="flex:1;display:grid;grid-template-columns:auto 1fr;align-items:center;padding:2px 8px">
<div class="select__placeholder" style="grid-area:1/1;color:#777">Select...</div>
<div class="select__input-container" style="grid-area:1/1"><input class="select__input" id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-haspopup="true" style="width:2px;border:0;outline:0;background:0"></div></div>
<div class="select__indicators" style="width:30px"></div></div></div></div>`;

const PAGE = `<style>body{font:14px sans-serif;margin:10px} input,select{height:30px} .row{margin-bottom:8px}</style><form>
<div class="row">${reactSelect("country", "Country")}</div>
<div class="row">${reactSelect("skills", "Skills", true)}</div>
<div class="row" id="ashby" class="ashby-application-form-field-entry"><label>Are you authorized to work?</label><div class="_yesno_x"><button type="button" data-option="yes" aria-pressed="false">Yes</button><button type="button" data-option="no" aria-pressed="false">No</button></div></div>
<div class="row"><label>Which office?<select id="lever" name="cards[x][field0]"><option value="">Select...</option><option value="Raleigh">Raleigh</option><option value="Durham">Durham</option></select></label></div>
<div class="row"><div class="iti" style="position:relative;display:inline-block"><div class="iti__flag-container" style="position:absolute;left:0;width:46px;height:30px"><div class="iti__selected-flag" role="combobox" aria-controls="iti-list" aria-expanded="false" title="United States: +1">US</div>
<ul class="iti__country-list" id="iti-list" role="listbox" style="display:none"><li role="option">United States +1</li></ul></div><input id="phone" type="tel" style="padding-left:52px;width:260px"></div></div>
<div class="row"><label>Start date <input id="date" placeholder="MM/DD/YYYY" inputmode="numeric" maxlength="10"></label></div>
</form>`;

const PLAIN = `<style>body{font:14px sans-serif} input{height:30px;width:200px}</style><form>
${["a", "b", "c", "d"].map((id) => `<p><input id="${id}" value=""></p>`).join("")}</form>`;

describe.skipIf(!executablePath)("eyes on real-site widgets", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  });
  afterAll(async () => browser.close());

  async function open(html: string) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html>${html}` }));
    await page.goto("https://careers.example.test/apply");
    const logs: string[] = [];
    const eyes = createEyes({
      page: page as unknown as PageLike,
      signal: new AbortController().signal,
      log: (event, data) => logs.push(`${event} ${JSON.stringify(data)}`),
      known: knownText(),
      budgetMs: 20_000,
    });
    return { page, eyes, logs };
  }

  /** The self-check as the fillers run it: the DOM says every field holds its answer. */
  async function check(eyes: ReturnType<typeof createEyes>, written: Array<Written & { selector: string }>) {
    const refilled: string[] = [];
    const doubted: string[] = [];
    const result = await selfCheck(
      written,
      {
        read: async () => new Map(written.map((w) => [w.key, { filled: true }])),
        refill: async (key) => void refilled.push(key),
        look: (items, again) => eyes.check(items.map((w) => ({ ...w, selector: written.find((x) => x.key === w.key)!.selector })), again),
        doubt: (keys) => doubted.push(...keys),
      },
      new AbortController().signal,
    );
    return { ...result, written: refilled, doubted };
  }

  const fill = async (page: Page) => {
    await page.evaluate(() => {
      const value = (id: string, html: string) => {
        const container = document.getElementById(id)!.closest(".select__value-container")!;
        container.querySelector(".select__placeholder")!.remove();
        container.insertAdjacentHTML("afterbegin", html);
      };
      value("country", '<div class="select__single-value" style="grid-area:1/1">United States</div>');
      value("skills", ["Python", "Go"].map((s) => `<div class="select__multi-value"><div class="select__multi-value__label">${s}</div></div>`).join(""));
      const yes = document.querySelector<HTMLButtonElement>('[data-option="yes"]')!;
      yes.setAttribute("aria-pressed", "true");
      yes.style.background = "#222";
      yes.style.color = "#fff";
    });
    await page.selectOption("#lever", "Raleigh");
    await page.fill("#phone", "(910) 555-0123");
    await page.fill("#date", "01/04/2027");
  };

  it("judges correctly filled widgets clean, with nothing written again", async () => {
    for (const lookedBefore of [true, false]) {
      const { page, eyes, logs } = await open(PAGE);
      const written = [
        { key: "country", selector: "#country", kind: "combobox", expected: ["United States"], options: ["United States", "Canada"] },
        { key: "skills", selector: "#skills", kind: "combobox", expected: ["Python", "Go"], options: ["Python", "Go", "Java"] },
        { key: "ashby", selector: "#ashby", kind: "yesno", expected: ["Yes"] },
        { key: "lever", selector: "#lever", kind: "select", expected: ["Raleigh"], options: ["Raleigh", "Durham"] },
        { key: "phone", selector: "#phone", kind: "tel", expected: ["9105550123"] },
        { key: "date", selector: "#date", kind: "text", expected: ["2027-01-04"] },
      ];
      if (lookedBefore) await eyes.before(written.map((w) => w.selector));
      await fill(page);
      const result = await check(eyes, written);
      expect(result, logs.join("\n")).toMatchObject({ lost: [], written: [], doubted: [] });
      expect(logs).toEqual(['eyes.check {"checked":6,"mismatched":0}']);
      await page.close();
    }
  });

  const plain = ["a", "b", "c", "d"].map((id) => ({ key: id, selector: `#${id}`, kind: "text", expected: ["Ada"] }));

  it("keeps a field that only looks odd, writing a plain box again and flagging it", async () => {
    const { page, eyes } = await open(PLAIN);
    for (const id of ["a", "b", "c"]) await page.fill(`#${id}`, "Ada");
    await expect(check(eyes, plain)).resolves.toMatchObject({ lost: [], written: ["d"], doubted: ["d"] });
    await page.close();
  });

  it("never writes a custom picker again just because it looks odd", async () => {
    const { page, eyes } = await open(PAGE);
    const written = [{ key: "country", selector: "#country", kind: "combobox", expected: ["United States"] }];
    await expect(check(eyes, written)).resolves.toMatchObject({ lost: [], written: [], doubted: ["country"] });
    await page.close();
  });

  it("disbelieves itself when it disagrees with much of a page", async () => {
    const { page, eyes, logs } = await open(PLAIN);
    await page.fill("#a", "Ada");
    await page.fill("#b", "Ada");
    await expect(check(eyes, plain)).resolves.toMatchObject({ lost: [], written: [], doubted: [] });
    expect(logs).toEqual(['eyes.check {"checked":4,"mismatched":0,"unreliable":true}']);
    await page.close();
  });

  it("takes back a field the site newly objects to, but not for a banner or an old message", async () => {
    const { page, eyes } = await open(`<div><input id="x" style="height:30px"><div class="error"></div></div>
      <div><input id="y" style="height:30px"><div class="error">This field is required</div></div>
      <div><input id="z" style="height:30px"><div role="alert"></div></div>`);
    const written = ["x", "y", "z"].map((id) => ({ key: id, selector: `#${id}`, kind: "text", expected: ["Ada"] }));
    await eyes.before(written.map((w) => w.selector));
    for (const id of ["x", "y", "z"]) await page.fill(`#${id}`, "Ada");
    await page.locator(".error").first().evaluate((el) => (el.textContent = "Please enter a valid name"));
    await page.locator('[role="alert"]').evaluate((el) => (el.textContent = "Please complete all required fields"));
    await expect(check(eyes, written)).resolves.toMatchObject({ lost: ["x"], written: ["x"], doubted: [] });
    await page.close();
  });
});
