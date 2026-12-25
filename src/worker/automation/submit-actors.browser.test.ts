import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AshbySubmitActor, GenericSubmitActor, GreenhouseSubmitActor, LeverSubmitActor, NoSubmitButtonError } from "./submit-actors";
import type { PageLike } from "./types";

/** The Submit button on a real Chrome DOM. No network. Skipped where no Chrome is installed (set CHROME_PATH). */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const FIELDS = `<label>First name <input id="first"></label><label>Email <input id="email" type="email"></label>`;
const NEWSLETTER = `<form id="news" class="newsletter"><input type="email" name="n" placeholder="Email"><button>Subscribe</button><button>Submit</button></form>`;

describe.skipIf(!executablePath)("submit button on a real browser DOM", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** A page with filled fields; every button or submit input notes its id when clicked. */
  async function open(html: string): Promise<Page> {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><title>Apply</title>${html}` }));
    await page.goto("https://careers.example.test/apply");
    await page.evaluate(() => {
      (window as unknown as { hits: string[] }).hits = [];
      addEventListener("submit", (e) => e.preventDefault(), true);
      addEventListener("click", (e) => {
        const el = e.composedPath()[0] as Element;
        const b = el.closest?.('button, input, [role="button"]') ?? el;
        (window as unknown as { hits: string[] }).hits.push(b.id || (b.textContent ?? ""));
      }, true);
      for (const input of Array.from(document.querySelectorAll<HTMLInputElement>("#first, #email"))) input.value = input.type === "email" ? "a@b.co" : "Sam";
    });
    return page;
  }
  const hits = (page: Page) => page.evaluate(() => (window as unknown as { hits: string[] }).hits);
  const actor = (page: Page) => new GenericSubmitActor(page as unknown as PageLike);
  const press = async (page: Page, waitMs = 0) => {
    await (await actor(page).locate({ waitMs })).press();
    return hits(page);
  };
  const why = async (page: Page) => {
    const error = await actor(page).locate().then(() => null, (e: unknown) => e);
    expect(await hits(page)).toEqual([]);
    expect(error).toBeInstanceOf(NoSubmitButtonError);
    return (error as NoSubmitButtonError).why;
  };
  const form = (inner: string) => `<main><form id="app">${FIELDS}${inner}</form></main>`;

  it.each([
    "Submit",
    "Submit application",
    "Submit My Application →",
    "Submit your application",
    "Submit the application",
    "Submit this application",
    "Submit & apply",
    "Send application",
    "Send my application",
    "Apply",
    "Apply now ›",
    "Complete application",
    "Finish your application",
    "Submit form",
    '<svg width="8" height="8"><title>arrow</title></svg> SUBMIT <span aria-hidden="true">arrow_forward</span>',
    'Submit <span style="position:absolute;width:1px;height:1px;overflow:hidden">your application to Acme</span>',
  ])("presses %s", async (label) => {
    const page = await open(form(`<button type="button" id="go">${label}</button><button type="button" id="save">Save draft</button>`));
    expect(await press(page)).toEqual(["go"]);
  });

  it("presses an input submit by its value, an icon button by its aria-label and a role=button", async () => {
    expect(await press(await open(form('<input type="submit" id="go" value="Submit Application">')))).toEqual(["go"]);
    expect(await press(await open(form('<button id="go" aria-label="Submit application"><svg width="9" height="9"></svg></button>')))).toEqual(["go"]);
    expect(await press(await open(form('<div role="button" id="go" style="width:80px">Submit</div>')))).toEqual(["go"]);
  });

  it.each([
    "Submit resume",
    "Submit a file",
    "Submit feedback",
    "Submit question",
    "Submit referral",
    "Submit review",
    "Submit comment",
    "Easy Apply",
    "Apply with LinkedIn",
    "Save",
    "Search",
    "Withdraw application",
    'Submit <span style="position:absolute;width:1px;height:1px;overflow:hidden">resume</span>',
  ])("never %s", async (label) => {
    expect(await why(await open(form(`<button id="go">${label}</button>`)))).toBe("none");
  });

  it("never a link, a cookie banner or a CAPTCHA button", async () => {
    const page = await open(
      form('<a role="button" href="/jobs">Submit</a><div id="cookie-banner"><button type="button">Submit</button></div><button id="hcaptchaSubmitBtn">Submit</button>'),
    );
    expect(await why(page)).toBe("none");
  });

  it("takes the last of a button shown twice in the form", async () => {
    const page = await open(form('<div style="position:sticky;top:0"><button type="button" id="top">Submit</button></div><button id="bottom">Submit application</button>'));
    expect(await press(page)).toEqual(["bottom"]);
  });

  it("ignores a hidden twin", async () => {
    const page = await open(form('<button id="go">Submit</button><button id="gone" style="display:none">Submit</button>'));
    expect(await press(page)).toEqual(["go"]);
  });

  it("chooses the application's form over a newsletter's", async () => {
    const page = await open(`<header><button>Apply now</button></header>${form('<button id="go">Submit</button>')}${NEWSLETTER}`);
    expect(await press(page)).toEqual(["go"]);
  });

  it("does not press the newsletter when the application's button is missing", async () => {
    expect(await why(await open(`${form("")}${NEWSLETTER}`))).toBe("none");
  });

  it("refuses two forms filled alike, and two different meanings", async () => {
    const two = `<form><input id="first"><button>Submit</button></form><form><input id="email"><button>Submit</button></form>`;
    expect(await why(await open(two))).toBe("many");
    expect(await why(await open(form('<button>Apply</button><button>Submit application</button>')))).toBe("many");
  });

  it("does not take an Apply that only leads down to the form", async () => {
    expect(await why(await open(`<main><button type="button">Apply now</button>${form("")}</main>`))).toBe("none");
  });

  it("says the button is greyed out", async () => {
    expect(await why(await open(form("<button disabled>Submit</button>")))).toBe("disabled");
    expect(await why(await open(form('<div role="button" aria-disabled="true">Submit</div>')))).toBe("disabled");
    expect(await why(await open(form("<fieldset disabled><button>Submit</button></fieldset>")))).toBe("disabled");
  });

  it("finds a footer bar, a button tied by form=, and a sticky bar beside formless fields", async () => {
    expect(await press(await open(`<main><form id="app">${FIELDS}</form><footer><button type="button" id="go">Submit application</button></footer></main>`))).toEqual(["go"]);
    expect(await press(await open(`<form id="app">${FIELDS}</form><div style="position:fixed;bottom:0"><button form="app" id="go">Submit</button></div>`))).toEqual(["go"]);
    expect(await press(await open(`<main><div>${FIELDS}</div><div style="position:fixed;bottom:0"><button type="button" id="go">Submit</button></div></main>`))).toEqual(["go"]);
  });

  it("finds a button in an open shadow root", async () => {
    const page = await open(form("<x-bar></x-bar>"));
    await page.evaluate(() => {
      document.querySelector("x-bar")!.attachShadow({ mode: "open" }).innerHTML = '<button type="button" id="go">Submit application</button>';
    });
    expect(await press(page)).toEqual(["go"]);
  });

  it("waits for a button that is rendered and enabled late", async () => {
    const page = await open(form('<div id="slot"></div>'));
    await page.evaluate(() => {
      setTimeout(() => (document.getElementById("slot")!.innerHTML = '<button id="go" disabled>Submit</button>'), 300);
      setTimeout(() => ((document.getElementById("go") as HTMLButtonElement).disabled = false), 700);
    });
    expect(await press(page, 5000)).toEqual(["go"]);
  });

  it("reports short, scrubbed button texts", async () => {
    const page = await open(form('<button type="button">Continue as sam@example.com</button><button type="button">Remove Sam_CV.pdf</button>'));
    await expect(actor(page).locate()).rejects.toMatchObject({ texts: ["Continue as [email]", "Remove [file]"] });
  });

  it("serves each adapter", async () => {
    const greenhouse = await open(`<button type="button">Apply</button><form id="application-form">${FIELDS}<input type="submit" id="go" value="Submit Application"></form>`);
    await (await new GreenhouseSubmitActor(greenhouse as unknown as PageLike).locate()).press();
    expect(await hits(greenhouse)).toEqual(["go"]);
    const ashby = await open(`<div>${FIELDS}<button type="submit">Upload File</button><button type="submit" id="go">Submit Application</button></div>`);
    await (await new AshbySubmitActor(ashby as unknown as PageLike).locate()).press();
    expect(await hits(ashby)).toEqual(["go"]);
    const lever = await open(`<form id="application-form">${FIELDS}<button type="button" id="go">Submit application</button><button id="hcaptchaSubmitBtn" style="display:none">Submit</button></form>`);
    await (await new LeverSubmitActor(lever as unknown as PageLike).locate()).press();
    expect(await hits(lever)).toEqual(["go"]);
  });
});
