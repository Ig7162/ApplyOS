/**
 * The picture as the runner takes it: a headed Chrome under a virtual display, driven over CDP, on an imitation of a
 * Greenhouse embed (tall page, invisible reCAPTCHA badge and its hidden challenge, styled self-ID selects).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { captureProofPicture } from "./proof-picture";
import type { PageLike } from "./types";

const chrome = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));
const xvfb = ["/usr/bin/Xvfb"].find((p) => existsSync(p));

/** A react-select as Greenhouse renders one: the chosen value beside a 2px input, and a hidden "required" input. */
const select = (id: string, label: string, value: string) => `<div class="field" style="margin:12px 0"><div class="select"><div class="select__container">
  <label id="${id}-label" for="${id}">${label}</label>
  <div class="select-shell" style="position:relative"><div class="select__control" style="display:flex;border:1px solid #999;height:36px;width:400px">
    <div class="select__value-container" style="flex:1;display:flex;background:#ff0000">
      <div class="select__single-value" style="flex:1">${value}</div>
      <div class="select__input-container"><input id="${id}" role="combobox" aria-labelledby="${id}-label" style="width:2px;opacity:0" value=""></div>
    </div>
  </div><input required aria-hidden="true" tabindex="-1" style="opacity:0;position:absolute;width:100%"></div>
</div></div></div>`;

const embed = (extra = "") => `<!doctype html><body style="margin:0;font:16px sans-serif;background:#fff">
<div style="margin:0 auto;width:600px"><form>
  <div style="background:#00ff00;height:60px"><label>First name <input id="first_name" value="Zelda"></label></div>
  <div style="height:750px"></div>
  <div style="background:#0000ff;height:60px">How did you hear about us?</div>
  <div style="height:750px"></div>
  <div class="eeoc"><h3>Voluntary Self-Identification</h3>
  ${select("gender", "Gender", "Female")}${select("veteran_status", "Veteran Status", "I am not a protected veteran")}</div>
  <div style="height:300px"></div>
  <button type="submit">Submit application</button>
</form></div>
<div class="grecaptcha-badge" style="width:256px;height:60px;position:fixed;bottom:14px;right:-186px;background:#000">
  <iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?size=invisible" width="256" height="60"></iframe>
  <textarea class="g-recaptcha-response" style="display:none"></textarea></div>
<div style="visibility:hidden;position:absolute;top:-10000px;opacity:0"><iframe title="recaptcha challenge expires in two minutes" src="https://www.google.com/recaptcha/api2/bframe" width="400" height="580"></iframe></div>
${extra}</body>`;

describe.skipIf(!chrome || !xvfb)("proof picture, headed over CDP", () => {
  const display = `:${90 + (process.pid % 400)}`;
  let screen: ChildProcess;
  beforeAll(async () => {
    screen = spawn(xvfb!, [display, "-screen", "0", "1280x1024x24"], { stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 800));
  });
  afterAll(() => void screen.kill());

  async function withPage(flags: string[], html: string, run: (page: Page, browser: Browser) => Promise<void>): Promise<void> {
    const profile = mkdtempSync(join(tmpdir(), "proof-"));
    const port = 9400 + (process.pid % 300) + flags.length;
    const proc = spawn(chrome!, ["--no-sandbox", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=900,600", "--no-first-run", "--host-resolver-rules=MAP * ~NOTFOUND", ...flags, "about:blank"],
      { env: { ...process.env, DISPLAY: display }, stdio: "ignore" });
    let browser: Browser | undefined;
    try {
      for (let i = 0; i < 100 && !browser; i++) {
        await new Promise((r) => setTimeout(r, 100));
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
      }
      const page = browser!.contexts()[0]!.pages()[0]!;
      await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: route.request().url().includes("google") ? "<body>x</body>" : html }));
      await page.goto("https://boards.example.test/embed/job_app");
      await run(page, browser!);
    } finally {
      await browser?.close();
      proc.kill();
      await new Promise((r) => setTimeout(r, 300));
      rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  /** Size, and how many strongly red / green / blue pixels the stored JPEG holds. */
  async function read(browser: Browser, jpeg: Buffer) {
    const page = await browser.newPage();
    const out = await page.evaluate(async (data) => {
      const img = await createImageBitmap(await (await fetch(data)).blob());
      const canvas = new OffscreenCanvas(img.width, img.height);
      const g = canvas.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, img.width, img.height).data;
      const n = { red: 0, green: 0, blue: 0 };
      for (let i = 0; i < px.length; i += 4) {
        const [r, gg, b] = [px[i]!, px[i + 1]!, px[i + 2]!];
        if (r > 190 && gg < 70 && b < 70) n.red++;
        if (gg > 190 && r < 70 && b < 70) n.green++;
        if (b > 190 && r < 70 && gg < 70) n.blue++;
      }
      return { width: img.width, height: img.height, ...n };
    }, `data:image/jpeg;base64,${jpeg.toString("base64")}`);
    await page.close();
    return out;
  }
  const layout = (page: Page) =>
    page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight, y: scrollY, x: document.querySelector("form")!.getBoundingClientRect().x }));

  it.each([
    ["at scale 1", []],
    ["at device scale 1.5", ["--force-device-scale-factor=1.5"]],
    // Scales that leave the viewport a fraction of a CSS pixel high.
    ["at device scale 1.25", ["--force-device-scale-factor=1.25"]],
    ["at device scale 1.75", ["--force-device-scale-factor=1.75"]],
  ])("pictures the whole tall page %s with the self-ID answers covered, and leaves it where it was", async (_name, flags) => {
    await withPage(flags, embed(), async (page, browser) => {
      await page.evaluate(() => scrollTo(0, 120));
      const before = await layout(page);
      const out = await captureProofPicture(page as unknown as PageLike, ["#gender", "#veteran_status"]);
      expect(out.outcome).toBe("TAKEN");
      expect(await layout(page)).toEqual(before);
      const image = await read(browser, out.picture!);
      expect(Math.abs(image.width - before.w)).toBeLessThanOrEqual(1);
      expect(Math.abs(image.height - before.h)).toBeLessThanOrEqual(1);
      expect(image.red).toBe(0);
      // Both ends of the page are there.
      expect(image.green).toBeGreaterThan(10_000);
      expect(image.blue).toBeGreaterThan(10_000);
    });
  }, 60_000);

  it("covers a styled select whose input was replaced, and refuses when it cannot be found at all", async () => {
    await withPage([], embed(), async (page, browser) => {
      await page.evaluate(() => document.getElementById("gender")!.remove());
      const out = await captureProofPicture(page as unknown as PageLike, ["#gender", "#veteran_status"]);
      expect(out.outcome).toBe("TAKEN");
      expect((await read(browser, out.picture!)).red).toBe(0);
      expect((await captureProofPicture(page as unknown as PageLike, ["#disability_status"])).outcome).toBe("COVER_MISSING");
    });
  }, 60_000);

  it("scales a very tall page down instead of refusing it", async () => {
    await withPage([], embed('<div style="height:17000px"></div>'), async (page, browser) => {
      const out = await captureProofPicture(page as unknown as PageLike, ["#gender", "#veteran_status"]);
      expect(out.outcome).toBe("TAKEN");
      const image = await read(browser, out.picture!);
      expect(image.width * image.height).toBeLessThanOrEqual(12_000_000);
      expect(image.red).toBe(0);
    });
  }, 90_000);

  it("refuses a page whose boxes keep moving", async () => {
    const moving = `<div id="m" style="position:absolute;top:0;width:200px;height:100px"><iframe width="200" height="100"></iframe></div>
      <script>let y=0;setInterval(()=>{y=(y+37)%300;document.getElementById("m").style.top=y+"px"},15)</script>`;
    await withPage([], embed(moving), async (page) => {
      expect((await captureProofPicture(page as unknown as PageLike, [])).outcome).toBe("MOVED");
    });
  }, 60_000);
});
