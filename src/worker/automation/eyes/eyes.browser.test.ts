import { existsSync, writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { knownText, MASK } from "@/domain/visual-check";
import type { AiSession, AskResult } from "../../ai/session";
import { installNameShim } from "../greenhouse-filler";
import type { PageLike } from "../types";
import { createEyes, type Eyes } from "./eyes";
import { decodePng, encodePng } from "./png";

/** Eyes against a real Chrome DOM with a scripted model. No network. Skipped without Chrome (set CHROME_PATH). */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const ORIGIN = "https://careers.example.test";

const NORMAL = `<main><form style="width:500px;font:16px sans-serif">
<p><label for="a">First name</label><br><input id="a" style="width:300px;height:36px"></p>
<p><label for="b">Why us?</label><br><textarea id="b" style="width:400px;height:90px"></textarea></p>
<p><label for="c">Country</label><br><select id="c" style="height:36px"><option value="">Select...</option><option value="us">United States</option></select></p>
<p><label for="d">Years</label><br><input id="d" style="width:80px;height:30px"></p>
<div class="select" style="width:300px"><label>Office</label><div class="select__control" style="border:1px solid #999;padding:8px">
<span class="single-value">Raleigh</span><input id="e" role="combobox" style="width:2px;border:0"></div></div>
</form></main>`;

const BROKEN = `<main style="font:16px sans-serif">
<p>City <input id="ghost" style="width:300px;height:36px;color:transparent"></p>
<p style="position:relative">Email <input id="under" style="width:300px;height:36px">
<div role="listbox" style="position:absolute;top:40px;left:0;width:500px;height:200px;background:#eee;z-index:9">Open menu</div></p>
<div style="margin-top:220px"><p>Phone <input id="bad" style="width:300px;height:36px" aria-invalid="false"></p></div>
<script>document.getElementById('bad').addEventListener('input', (e) => e.target.setAttribute('aria-invalid', 'true'));</script></main>`;

const DROPDOWN = `<main style="font:16px sans-serif;padding:40px">
<form id="f"><p>Signed in as Ada Lovelace (ada@example.com)</p><p>Phone <input value="910-555-0123" style="height:30px"></p>
<div class="row"><p>Preferred office *</p>
<div id="dd" style="cursor:pointer;border:1px solid #999;width:260px;padding:8px"><span id="shown">Select...</span></div>
<div id="list" hidden style="border:1px solid #999;width:260px"><div style="cursor:pointer">Durham</div><div style="cursor:pointer">Raleigh</div></div></div>
<button>Submit application</button></form>
<script>window.submitted = false; document.getElementById('f').onsubmit = (e) => { e.preventDefault(); window.submitted = true; };
const dd = document.getElementById('dd'), list = document.getElementById('list');
dd.onclick = () => { list.hidden = !list.hidden; };
for (const o of list.children) o.onclick = () => { document.getElementById('shown').textContent = o.textContent; list.hidden = true; };</script></main>`;

const WAY_ON = `<main style="font:16px sans-serif;padding:40px"><form id="f"><p>Notes <input></p>
<div style="cursor:pointer;border:1px solid #000;width:160px;padding:8px">Next step</div>
<p><button style="width:200px;height:40px">Submit application</button></p></form></main>`;

const CAPTCHA = `${DROPDOWN}<div class="g-recaptcha" style="width:300px;height:80px;border:1px solid">I'm not a robot</div>`;

describe.skipIf(!executablePath)("eyes in Chrome", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox"] });
  });
  afterAll(async () => browser.close());

  async function open(html: string): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: `<!doctype html>${html}` }));
    await page.goto(`${ORIGIN}/apply`);
    return page;
  }

  /** A model that answers with the mark whose element matches `pick`, and keeps what it was shown. */
  function setup(page: Page, pick?: { selector: string; action: string }, over: Partial<PageLike> = {}) {
    const images: Buffer[] = [];
    const logs: string[] = [];
    const see = async (_prompt: string, png: Buffer): Promise<AskResult> => {
      images.push(png);
      const mark = pick ? await page.locator(pick.selector).getAttribute("data-applyos-eye") : null;
      return { ok: true, provider: "gemini", text: JSON.stringify({ action: pick?.action ?? "none", mark: mark ? Number(mark) : null, widget: "dropdown" }) };
    };
    const base = page as unknown as PageLike;
    const eyes: Eyes = createEyes({
      page: Object.assign(Object.create(base) as PageLike, {
        url: () => page.url(),
        evaluate: base.evaluate.bind(base),
        locator: base.locator.bind(base),
        screenshot: page.screenshot.bind(page),
        ...over,
      }),
      signal: new AbortController().signal,
      log: (event, data) => logs.push(`${event} ${JSON.stringify(data)}`),
      known: knownText("Ada Lovelace", "ada@example.com", { phone: "9105550123" }),
      ai: { see } as unknown as AiSession,
      budgetMs: 20_000,
    });
    return { eyes, images, logs };
  }

  const items = (ids: string[], kind: (id: string) => string, expected: (id: string) => string) =>
    ids.map((id) => ({ key: id, selector: `#${id}`, kind: kind(id), expected: [expected(id)] }));

  it("raises no alarm on an ordinary filled form", async () => {
    const page = await open(NORMAL);
    const { eyes, logs } = setup(page);
    await eyes.before(["#a", "#b", "#c", "#d", "#e"]);
    await page.fill("#a", "Ada");
    await page.fill("#b", "I like the work.");
    await page.selectOption("#c", "us");
    await page.fill("#d", "1");
    const values: Record<string, string> = { a: "Ada", b: "I like the work.", c: "United States", d: "1", e: "Raleigh" };
    const wrong = await eyes.check(items(Object.keys(values), (id) => (id === "b" ? "textarea" : id === "c" ? "select" : id === "e" ? "combobox" : "text"), (id) => values[id]!));
    expect([...wrong.hard, ...wrong.soft]).toEqual([]);
    expect(logs).toContain('eyes.check {"checked":5,"mismatched":0}');
    await page.close();
  });

  it("catches a value the screen does not show, a covered box and a new red state", async () => {
    const page = await open(BROKEN);
    const { eyes } = setup(page);
    await eyes.before(["#ghost", "#under", "#bad"]);
    await page.fill("#ghost", "Wilmington");
    await page.locator("#under").evaluate((el) => ((el as HTMLInputElement).value = "ada@example.com"));
    await page.fill("#bad", "1");
    const wrong = await eyes.check(items(["ghost", "under", "bad"], () => "text", () => "x"));
    expect([...wrong.hard]).toEqual(["bad"]);
    expect([...wrong.soft].sort()).toEqual(["ghost", "under"]);
    await page.close();
  });

  it("works a dropdown the reader cannot, with the candidate's data masked out of what was sent", async () => {
    const page = await open(DROPDOWN);
    const { eyes, images, logs } = setup(page, { selector: "#dd", action: "open_list" });
    const [orphan] = await eyes.orphans();
    expect(orphan).toMatchObject({ label: "Preferred office", required: true });
    const boxes = await Promise.all(["p:nth-of-type(1)", "input"].map(async (s) => (await page.locator(s).first().boundingBox())!));
    await expect(eyes.rescue({ label: orphan!.label, selector: orphan!.selector, kind: "combobox", required: true, values: ["Raleigh"] })).resolves.toBe(true);
    expect(await page.locator("#shown").textContent()).toBe("Raleigh");
    expect(await page.evaluate("window.submitted")).toBe(false);
    expect(eyes.helped("Preferred office")).toBe(true);
    expect(logs.join("\n")).toContain('"outcome":"FILLED"');
    expect(logs.join("\n")).not.toContain("Raleigh");

    const sent = decodePng(images[0]!);
    if (process.env.EYES_SHOTS) writeFileSync(`${process.env.EYES_SHOTS}/dropdown.png`, images[0]!);
    // The crop starts 90px above the control: the lines above it that are in it must be solid.
    const control = (await page.locator("#dd").boundingBox())!;
    const clip = { x: Math.max(0, Math.floor(control.x - 60)), y: Math.max(0, Math.floor(control.y - 90)) };
    let tested = 0;
    for (const box of boxes) {
      const x = Math.round(box.x + 20 - clip.x);
      const y = Math.round(box.y + box.height / 2 - clip.y);
      if (y < 0) continue;
      tested += 1;
      expect([...sent.data.subarray((y * sent.width + x) * 4, (y * sent.width + x) * 4 + 3)]).toEqual([...MASK]);
    }
    expect(tested).toBeGreaterThan(0);
    // And not everything: the control itself is there to be seen.
    const at = (Math.round(control.y + 3 - clip.y) * sent.width + Math.round(control.x + control.width - 20 - clip.x)) * 4;
    expect([...sent.data.subarray(at, at + 3)]).toEqual([255, 255, 255]);
    await page.close();
  });

  it("sends nothing when the picture cannot be vouched for", async () => {
    const page = await open(DROPDOWN);
    const request = { label: "Preferred office", selector: "#dd", kind: "combobox", required: true, values: ["Raleigh"] };
    const wrongSize = setup(page, { selector: "#dd", action: "open_list" }, {
      screenshot: (async () => encodePng({ width: 10, height: 10, data: new Uint8Array(400) })) as unknown as NonNullable<PageLike["screenshot"]>,
    });
    await expect(wrongSize.eyes.rescue(request)).resolves.toBe(false);
    expect(wrongSize.images).toHaveLength(0);
    // The page moves between measuring and the picture.
    const moving = setup(page, { selector: "#dd", action: "open_list" }, {
      screenshot: (async (options: Parameters<Page["screenshot"]>[0]) => {
        const image = await page.screenshot(options);
        await page.evaluate("document.querySelector('input').style.marginLeft = (Math.random() * 40 + 1) + 'px'");
        return image;
      }) as unknown as NonNullable<PageLike["screenshot"]>,
    });
    await expect(moving.eyes.rescue(request)).resolves.toBe(false);
    expect(moving.images).toHaveLength(0);
    await page.close();
  });

  it("refuses a submit button the model picks", async () => {
    const page = await open(WAY_ON);
    const { eyes, images } = setup(page, { selector: "button", action: "next_button" });
    const picked = await eyes.wayOn();
    expect(images).toHaveLength(1);
    expect(picked).toMatchObject({ text: "Submit application", type: "submit" });
    const { isSubmitControl, classifyClick } = await import("../generic/clicks");
    expect(isSubmitControl(picked!)).toBe(true);
    expect(classifyClick(picked!, { hasForm: true, entries: { education: 0, experience: 0 }, added: { education: 0, experience: 0 } })).toBeNull();
    const { GenericActor } = await import("../generic/actions");
    await page.evaluate(installNameShim);
    const actor = new GenericActor(page as unknown as PageLike, { fieldTimeoutMs: 3000, optionWaitMs: 500, sleep: (ms) => page.waitForTimeout(ms) });
    await expect(actor.pickFromMarked(picked!.selector, () => 0)).rejects.toThrow("REFUSED");
    await page.close();
  });

  it("stops asking for the rest of a run after two unanswered calls", async () => {
    const page = await open(DROPDOWN);
    let asked = 0;
    const { eyes, logs } = setup(page);
    const silent = createEyes({
      page: Object.assign(Object.create(page as unknown as PageLike) as PageLike, {
        url: () => page.url(), evaluate: page.evaluate.bind(page), locator: page.locator.bind(page), screenshot: page.screenshot.bind(page),
      }),
      signal: new AbortController().signal,
      log: (event) => void logs.push(event),
      known: knownText("Ada Lovelace", "ada@example.com", { phone: "9105550123" }),
      ai: { see: async (): Promise<AskResult> => (asked++, { ok: false, code: "TIMEOUT", provider: "gemini" } as unknown as AskResult) } as unknown as AiSession,
      budgetMs: 20_000,
    });
    expect(eyes.canHelp).toBe(true);
    const [orphan] = await silent.orphans();
    for (const label of ["First office", "Second office", "Third office", "Fourth office"]) {
      await expect(silent.rescue({ label, selector: orphan!.selector, kind: "combobox", required: true, values: ["Raleigh"] })).resolves.toBe(false);
    }
    expect(asked).toBe(2);
    expect(silent.canHelp).toBe(false);
    expect(logs.filter((l) => l === "eyes.help_off")).toHaveLength(1);
    await page.close();
  });

  it("never asks on a CAPTCHA page, and never about a private question", async () => {
    const page = await open(CAPTCHA);
    const { eyes, images } = setup(page, { selector: "#dd", action: "open_list" });
    const request = { label: "Preferred office", selector: "#dd", kind: "combobox", required: true, values: ["Raleigh"] };
    await expect(eyes.rescue(request)).resolves.toBe(false);
    await eyes.wayOn();
    await page.locator(".g-recaptcha").evaluate((el) => el.remove());
    await expect(eyes.rescue({ ...request, label: "Gender" })).resolves.toBe(false);
    expect(images).toHaveLength(0);
    await page.close();
  });
});
