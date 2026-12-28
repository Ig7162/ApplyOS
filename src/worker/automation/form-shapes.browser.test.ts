import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readAshbyFields } from "./ashby-filler";
import { readFormFields } from "./greenhouse-filler";
import { readLeverFields } from "./lever-filler";
import type { PageLike } from "./types";

/** Forms that live rounds found rejected whole, or read wrong, over one question. Real Chrome DOM, no network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const LONG_ANSWER = `Yes, ${"I have worked with a team on a product that people use every day, ".repeat(5)}and more`;
const LONG_ID = `question_${"very_long_name_".repeat(25)}`;

const LEVER = `<form id="application-form"><ul>
<li class="application-question"><label><div class="application-label">Full name</div><div class="application-field"><input type="text" name="name"></div></label></li>
<li class="application-question"><div class="application-label">Which describes you?</div><div class="application-field"><ul>
  <li><label><input type="radio" name="cards[0b8f][field0]" value="${LONG_ANSWER}"><span>${LONG_ANSWER}</span></label></li>
  <li><label><input type="radio" name="cards[0b8f][field0]" value="No"><span>No</span></label></li></ul></div></li>
</ul></form>`;
const GREENHOUSE = `<form id="application-form"><label for="first_name">First Name</label><input id="first_name" type="text"><label for="${LONG_ID}">Why us?</label><textarea id="${LONG_ID}"></textarea></form>`;

const title = (text: string, id: string, extra = "") => `<label class="_heading_1 ${extra} ashby-application-form-question-title" for="${id}">${text}</label>`;
const field = (body: string) => `<div class="_fieldEntry_1 ashby-application-form-field-entry">${body}</div>`;
const list = (prompt: string, options: string[]) => `<div class="_c_1 ashby-application-form-input-dropdown"><select class="ashby-application-form-input-dropdown-select"><option disabled hidden value="">${prompt}</option>${options.map((o, i) => `<option value="${i + 1}">${o}</option>`).join("")}</select></div>`;
const dates = list("Month...", ["January", "February"]) + list("Year...", ["2027", "2026"]);
const E = "_systemfield_education_history";
const ASHBY = `<main>
${field(`${title("Phone", "p")}<input id="p" type="tel" required placeholder="1-415-555-1234..."><div class="ashby-application-form-texting-consent-description"><div><p>Check <strong>Yes</strong> or <strong>No</strong> to indicate your agreement to receive text message updates regarding your job application.</p><p>View our policy</p></div>
  <div><label><input type="radio" name="communicationConsent" value="given"><p><strong>Yes</strong> - I consent to receiving text messages</p></label><label><input type="radio" name="communicationConsent" value="notGiven"><p><strong>No</strong> - I do not consent to receiving text messages</p></label></div></div>`)}
${field(`${title("Education History", E, "_required_1")}<div><div class="_e_1 ashby-application-form-input-education-entry"><div class="ashby-application-form-input-education-entry-header"><span>Education</span><button disabled><span>Delete</span></button></div>
  <div>${title("School", `${E}-school`)}<div><input role="combobox" aria-expanded="false" placeholder="Search schools..."><button type="button"></button></div></div>
  <div>${title("Degree", `${E}-degree`)}<input id="${E}-degree" type="text"></div><div>${title("Field of Study", `${E}-major`)}<input id="${E}-major" type="text"></div>
  <div>${title("Start Date", `${E}-startDate`)}<div id="${E}-startDate">${dates}</div></div>
  <div><div>${title("End Date", `${E}-endDate`)}<div id="${E}-endDate">${dates}</div></div><label class="ashby-application-form-question-title" for="${E}-isCurrent"><div><span><input type="checkbox" id="${E}-isCurrent"></span>Still Student?</div></label></div>
</div></div><button>+ Add Education</button>`)}
${field(`${title("Please certify the following. ".repeat(25), "c")}<input id="c" type="text">`)}
</main>`;

describe.skipIf(!executablePath)("forms one question used to spoil", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });
  const open = async (body: string): Promise<Page> => {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><title>Apply</title>${body}`);
    return page;
  };

  it("Lever: an answer too long to be part of a selector", async () => {
    const page = await open(LEVER);
    const fields = await readLeverFields(page satisfies PageLike, true);
    expect(fields.map((f) => [f.label, f.kind])).toEqual([["Full name", "text"], ["Which describes you?", "radio"]]);
    const [first, second] = fields[1]?.optionSelectors ?? [];
    await page.check(first!);
    expect(await page.locator(first!).getAttribute("value")).toBe(LONG_ANSWER);
    expect(await page.locator(second!).getAttribute("value")).toBe("No");
    await page.close();
  });

  it("Greenhouse: a box whose id is too long", async () => {
    const page = await open(GREENHOUSE);
    const fields = await readFormFields(page satisfies PageLike, true);
    expect(fields.map((f) => f.label)).toEqual(["First Name", "Why us?"]);
    expect(await page.locator(fields[1]!.selector).count()).toBe(1);
    await page.close();
  });

  it("Ashby: phone with a texting question, the education block and a question as long as a paragraph", async () => {
    const page = await open(ASHBY);
    const fields = await readAshbyFields(page satisfies PageLike, true);
    expect(fields.map((f) => [f.label.slice(0, 20), f.kind, f.required])).toEqual([
      ["Phone", "tel", true], ["Check Yes or No to i", "radio", false],
      ["School", "combobox", true], ["Degree", "text", true], ["Field of Study", "text", true],
      ["Start Date Month", "select", true], ["Start Date Year", "select", true], ["End Date Month", "select", true], ["End Date Year", "select", true],
      ["Still Student?", "checkbox", false], ["Please certify the f", "text", false],
    ]);
    expect(fields[1]?.options).toEqual(["Yes - I consent to receiving text messages", "No - I do not consent to receiving text messages"]);
    for (const f of fields.filter((x) => ["tel", "text", "combobox", "select"].includes(x.kind))) expect(await page.locator(`${f.selector} [data-applyos-control]`).count()).toBe(1);
    await page.close();
  });
});
