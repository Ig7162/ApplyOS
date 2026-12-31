import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installNameShim } from "../greenhouse-filler";
import { installDom } from "./dom";
import { GenericActor } from "./actions";
import { pageScanSchema, scanPage } from "./scan";

/** Menu placeholders never become labels, and masked phone inputs take national digits. Skipped without Chrome. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

describe.skipIf(!executablePath)("generic labels and masked phones on a real browser DOM", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it("follows aria-labelledby and formField labels, never a placeholder word", async () => {
    const page = await browser.newPage();
    await page.setContent(`<main>
      <span id="q">Preferred shift</span><span id="chain" aria-labelledby="q"></span><span id="ph">Select...</span>
      <div><select aria-labelledby="ph chain"><option value="">Select</option><option value="d">Day</option></select></div>
      <div data-automation-id="formField-hear"><label>Select</label><div data-automation-id="formLabel">How Did You Hear About Us? *</div>
        <button type="button" aria-haspopup="listbox" aria-label="Select One Required">Select One</button></div>
      <div data-automation-id="formField-x"><button type="button" aria-haspopup="listbox" aria-label="Select One">Select One</button></div>
      <div><input type="radio" name="textbox" aria-label="A"><input type="radio" name="textbox" aria-label="B"></div>
    </main>`);
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    const scan = pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120, workday: true }));
    const labels = scan.fields.map((f) => f.label);
    expect(labels.slice(0, 2)).toEqual(["Preferred shift", "How Did You Hear About Us? *"]);
    expect(labels.slice(2).every((l) => /^Unlabelled field \d+ on this page$/.test(l))).toBe(true);
    await page.close();
  }, 60_000);

  it("reads a site's own \"No answer\" as empty, and the user's pick as filled", async () => {
    const page = await browser.newPage();
    const radios = (name: string, checked: string) => `<fieldset><legend>${name}</legend>${["No answer", "Yes", "No"].map((o, i) => `<label><input type="radio" name="${name}" value="${i}"${o === checked ? " checked" : ""}>${o}</label>`).join("")}</fieldset>`;
    await page.setContent(`<main>
      <label for="a">Are you willing to relocate? *</label><select id="a" required><option value="0">No answer</option><option value="1">Yes</option><option value="2">No</option></select>
      <label for="b">Are you willing to travel? *</label><select id="b" required><option value="1">Yes</option><option value="0" selected>No answer</option></select>
      <label for="c">Can you lift 20 pounds? *</label><select id="c" required><option value="0">No answer</option><option value="1" selected>Yes</option></select>
      ${radios("Can you start in June?", "No answer")}${radios("Can you start in July?", "Yes")}
    </main>`);
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    const read = async () => pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120, workday: false })).fields.map((f) => [f.label.replace(/\s*\*$/, ""), f.filled]);
    expect(await read()).toEqual([["Are you willing to relocate?", false], ["Are you willing to travel?", false], ["Can you lift 20 pounds?", true], ["Can you start in June?", false], ["Can you start in July?", true]]);
    await page.selectOption("#a", { label: "Yes" });
    expect((await read())[0]).toEqual(["Are you willing to relocate?", true]);
    await page.close();
  }, 60_000);

  it("types only the national digits when a masked input rejects the saved form", async () => {
    const page = await browser.newPage();
    await page.setContent(`<input id="p" type="tel"><script>
      const p = document.getElementById('p');
      // Takes at most ten digits: a leading country code pushes the last one off.
      p.addEventListener('input', () => { p.value = p.value.replace(/\\D/g, '').slice(0, 10); });
    </script>`);
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    const actor = new GenericActor(page, { fieldTimeoutMs: 8000, optionWaitMs: 1000, sleep: async () => {} });
    await actor.fillText("#p", "+1 (910) 555-0188", "tel");
    expect(await page.locator("#p").inputValue()).toBe("9105550188");
    await page.close();
  }, 60_000);
});
