import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureProofPicture } from "./proof-picture";
import type { PageLike } from "./types";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));

const form = (extra: string) => `<!doctype html><body style="margin:0;font:16px sans-serif;background:#fff;width:800px">
<form style="padding:16px">
  <div id="name" style="background:#00ff00;height:60px"><label>First name <input name="first" value="Zelda"></label></div>
  ${extra}
  <button type="submit">Submit application</button>
</form></body>`;
const EEO = `<fieldset style="border:0;padding:0"><legend>Voluntary Self-Identification</legend>
  <div id="answer" style="background:#ff0000;height:60px"><label>Gender <select name="gender"><option>Female</option></select></label></div></fieldset>
  <div id="after" style="background:#0000ff;height:60px">How did you hear about us?</div>`;

describe.skipIf(!executablePath)("proof picture", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath });
  });
  afterAll(async () => browser.close());

  async function open(html: string): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 800, height: 400 } });
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("https://jobs.example.test/apply");
    return page;
  }
  /** The colour a browser reads at a point of the stored JPEG. */
  async function pixels(jpeg: Buffer, points: Array<[number, number]>): Promise<{ size: number[]; colours: number[][] }> {
    const page = await browser.newPage();
    const out = await page.evaluate(
      async ({ url, points }) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const g = canvas.getContext("2d")!;
        g.drawImage(img, 0, 0);
        return { size: [img.width, img.height], colours: points.map(([x, y]) => Array.from(g.getImageData(x!, y!, 1, 1).data).slice(0, 3)) };
      },
      { url: `data:image/jpeg;base64,${jpeg.toString("base64")}`, points },
    );
    await page.close();
    return out;
  }
  const centre = async (page: Page, id: string): Promise<[number, number]> => {
    const box = (await page.locator(`#${id}`).boundingBox())!;
    return [Math.round(box.x + box.width - 40), Math.round(box.y + box.height / 2)];
  };

  it("covers self-identification answers on the image and leaves the page alone", async () => {
    const page = await open(form(EEO));
    const html = await page.content();
    const points = [await centre(page, "name"), await centre(page, "answer")];
    const jpeg = (await captureProofPicture(page as unknown as PageLike, ['[name="gender"]'])).picture;
    expect(jpeg).not.toBeNull();
    expect(jpeg!.length).toBeLessThan(1_500 * 1024);
    const { colours, size } = await pixels(jpeg!, points);
    expect(size[0]).toBe(800);
    const [name, answer] = colours as [number[], number[]];
    expect(name[1]).toBeGreaterThan(200);
    expect(name[0]).toBeLessThan(60);
    // Grey paint, not the red box with its chosen option.
    expect(Math.abs(answer[0]! - answer[1]!)).toBeLessThan(20);
    expect(await page.content()).toBe(html);
    await page.close();
  });

  it("starts just above the first field under a job description, with the cover still on its answer", async () => {
    const description = `<header><input type="search"></header><div style="height:1500px;background:#ffff00">About the job</div>`;
    const page = await open(form(EEO).replace("<form", `${description}<form`));
    const points = [await centre(page, "name"), await centre(page, "answer")];
    const formTop = (await page.locator("#name").boundingBox())!.y;
    const jpeg = (await captureProofPicture(page as unknown as PageLike, ['[name="gender"]'])).picture;
    const full = await page.evaluate(() => document.documentElement.scrollHeight);
    const crop = Math.floor(formTop - 48);
    const { colours, size } = await pixels(jpeg!, points.map(([x, y]) => [x, y - crop] as [number, number]));
    expect(Math.abs(size[1]! - (full - crop))).toBeLessThanOrEqual(2);
    const [name, answer] = colours as [number[], number[]];
    expect(name[1]).toBeGreaterThan(200);
    expect(name[0]).toBeLessThan(60);
    expect(Math.abs(answer[0]! - answer[1]!)).toBeLessThan(20);
    await page.close();
  });

  it.each([
    ["a password box", "PASSWORD", '<label>Password <input type="password"></label>'],
    ["a social security box", "ID_OR_BIRTH_DATE", '<label>Social Security Number <input name="x1"></label>'],
    ["a date of birth box", "ID_OR_BIRTH_DATE", '<div><p>Date of birth</p><input name="x2"></div>'],
    ["a CAPTCHA challenge", "CAPTCHA", '<div class="g-recaptcha" style="width:300px;height:80px">robot?</div>'],
  ])("takes no picture beside %s", async (_name, outcome, extra) => {
    const page = await open(form(extra));
    expect(await captureProofPicture(page as unknown as PageLike, [])).toEqual({ outcome, picture: null });
    await page.close();
  });

  it("takes none when a field to cover cannot be found", async () => {
    const page = await open(form(""));
    expect(await captureProofPicture(page as unknown as PageLike, ["#gone"])).toEqual({ outcome: "COVER_MISSING", picture: null });
    await page.close();
  });
});
