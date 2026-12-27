/**
 * "Just the question" in a real Chrome at phone size: the real AskFlow with stubbed Server Actions, and the real crop
 * code against a form drawn in the page. Skipped where no Chrome is installed. ASK_SHOTS=<dir> saves screenshots.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildQuestions } from "@/domain/ask-flow";
import { reportEntry } from "@/domain/fill-report";
import { CROP_BANNED_TEXT } from "@/domain/question-crops";
import { cropAreaInPage } from "@/worker/processors/question-crops";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SHOTS = process.env.ASK_SHOTS;
const ORIGIN = "https://app.example.test";

const STUBS: Record<string, string> = {
  "@/app/applications/[id]/live/actions": `export const sendRunSignalAction = async (id, kind) => { window.__sent.push([kind]); return { ok: true }; };`,
  "@/app/applications/[id]/live/inline-fix-actions": `
    export const submitInlineFixAction = async (id, label, values) => { window.__sent.push(["fix", label, values]); return { ok: true, saved: false, at: "t" }; };
    export const tickConsentAction = async (id, label, wording) => { window.__sent.push(["consent", label, wording]); return { ok: true, saved: false, at: "t" }; };
    export const getInlineFixStateAction = async () => window.__result;`,
  "@/app/applications/[id]/live/save-profile-actions": `export const saveToProfileAction = async (id, label, values, replace) => { window.__sent.push(["save", label, values, replace]); return { status: "saved" }; };`,
  "next/navigation": `export const useRouter = () => ({ refresh() {}, replace() {} });`,
  "next/link": `import { createElement } from "react"; export default function Link(props) { return createElement("a", props); }`,
};

const ENTRY = `
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { AskFlow } from "@/components/ask/ask-flow";
createRoot(document.getElementById("root")).render(h(AskFlow, {
  applicationId: "a", company: "Northwind", role: "Software Engineer, New Grad", state: "waiting", reason: "UNKNOWN_FIELD",
  questions: window.__questions, saves: window.__saves, nextHref: "/applications/b/ask",
}));
`;

const open = (label: string, kind: string, options?: string[]) => reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", options });
const ESSAY = "Describe a system you worked on that had to keep running while you changed it: what did you do, what went wrong, and what would you do differently today?";
/** Longer than a report label: answered on the form, but still shown whole. */
const LONG = "Northwind builds software for warehouses across three continents. Thinking about a system you have worked on that had to keep running while you changed it, describe what you did, what went wrong, and what you would do differently if you did it again today.";
const COUNTRIES = Array.from({ length: 40 }, (_, i) => `Office location ${i + 1}`);
const CONSENT = `I have read the Northwind Applicant Privacy Notice and agree that Northwind may process the information in this application ${"to review it, contact me about it, and keep a record of the decision. ".repeat(3)}I understand I can ask for it to be deleted.`;
const ENTRIES = [
  open("Are you legally authorized to work in the United States?", "radio", ["Yes", "No"]),
  open("Which office would you like to work from?", "select", COUNTRIES),
  open(ESSAY, "textarea"),
  open("When can you start?", "date"),
  open("Which of these have you used?", "checkboxes", ["Docker", "Kubernetes", "Terraform"]),
  open(CONSENT, "checkbox"),
  open(LONG, "textarea"),
];

/** The fake job form the picture is taken of. */
const FORM = `<body style="margin:0;font:16px sans-serif;background:#fff;color:#111">
<div style="width:700px;margin:0 auto;padding-top:120px">
<div style="margin-bottom:24px"><label for="a">First name</label><br><input id="a" value="Alex" style="width:320px;height:36px"></div>
<fieldset id="q" style="border:0;padding:0;margin:0 0 24px"><legend>Are you legally authorized to work in the United States? *</legend>
<label><input type="radio" name="auth"> Yes</label> <label><input type="radio" name="auth"> No</label></fieldset>
<div style="margin-bottom:24px"><label for="s">Social Security Number</label><br><input id="s" style="width:320px;height:36px"></div>
<div><label for="p">Password</label><br><input id="p" type="password" style="width:320px;height:36px"></div>
</div></body>`;

async function bundle(): Promise<{ js: string; css: string }> {
  const load = createRequire(join(ROOT, "node_modules/.pnpm/node_modules/x.js"));
  type Loader = (b: { onResolve(o: object, f: (a: { path: string }) => object | undefined): void; onLoad(o: object, f: (a: { path: string }) => object): void }) => void;
  const esbuild = load("esbuild") as { build(o: Record<string, unknown> & { plugins: { name: string; setup: Loader }[] }): Promise<{ outputFiles: { text: string }[] }> };
  const built = await esbuild.build({
    stdin: { contents: ENTRY, resolveDir: join(ROOT, "src"), loader: "tsx" },
    bundle: true, write: false, format: "esm", jsx: "automatic", tsconfig: join(ROOT, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"', "process.env": "{}" },
    plugins: [{
      name: "stubs",
      setup(b) {
        b.onResolve({ filter: /^(@\/app\/|next\/)/ }, (a) => (a.path in STUBS ? { path: a.path, namespace: "stub" } : undefined));
        b.onLoad({ filter: /.*/, namespace: "stub" }, (a) => ({ contents: STUBS[a.path]!, loader: "js", resolveDir: ROOT }));
      },
    }],
  });
  const tw = createRequire(join(realpathSync(join(ROOT, "node_modules/.pnpm/node_modules/@tailwindcss/node")), "x.js"));
  const { compile } = tw("@tailwindcss/node") as { compile(css: string, o: { base: string; onDependency(): void }): Promise<{ build(c: string[]): string }> };
  const compiler = await compile(readFileSync(join(ROOT, "src/app/globals.css"), "utf8"), { base: join(ROOT, "src/app"), onDependency: () => undefined });
  const words = new Set<string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name));
      else if (/\.tsx?$/.test(e.name) && !e.name.includes(".test.")) for (const w of readFileSync(join(dir, e.name), "utf8").split(/[\s"'`{}]+/)) words.add(w);
    }
  };
  walk(join(ROOT, "src/components"));
  return { js: built.outputFiles[0]!.text, css: compiler.build([...words]) };
}

describe.skipIf(!executablePath)("just the question, on a phone", () => {
  let browser: Browser;
  let assets: { js: string; css: string };
  let crop = "";

  /** The real crop code on a real DOM, with the field's rectangle in screen pixels as focusField gives it. */
  async function cropOf(page: Page, selector: string) {
    const rect = await page.evaluate((s) => {
      const r = document.querySelector(s)!.getBoundingClientRect();
      const side = Math.max(0, (window.outerWidth - window.innerWidth) / 2);
      return { x: window.screenX + side + r.x, y: window.screenY + Math.max(0, window.outerHeight - window.innerHeight - side) + r.y, width: r.width, height: r.height };
    }, selector);
    return page.evaluate(cropAreaInPage, { rect, banned: CROP_BANNED_TEXT });
  }

  beforeAll(async () => {
    assets = await bundle();
    browser = await chromium.launch({ executablePath: executablePath!, args: ["--no-sandbox"] });
  }, 120_000);
  afterAll(async () => void (await browser?.close()));

  it("pictures the question with its control, and refuses ID and password areas", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.setContent(FORM);
    const clip = await cropOf(page, 'input[name="auth"]');
    expect(clip).not.toBeNull();
    const box = (await page.locator("#q").boundingBox())!;
    expect(clip!.y).toBeLessThanOrEqual(box.y);
    expect(clip!.y + clip!.height).toBeGreaterThanOrEqual(box.y + box.height);
    // Tight: the neighbours are left out.
    expect(clip!.height).toBeLessThan(120);
    // And no wider than its words need.
    expect(clip!.width).toBeLessThan(box.width);
    crop = `data:image/jpeg;base64,${(await page.screenshot({ type: "jpeg", quality: 60, clip: clip! })).toString("base64")}`;
    expect(await cropOf(page, "#s")).toBeNull();
    expect(await cropOf(page, "#p")).toBeNull();
    await page.close();
  });

  async function start(theme: "light" | "dark" = "light", size = { width: 390, height: 844 }, saves: Record<string, { gap: boolean }> = {}) {
    const context = await browser.newContext({ viewport: size, hasTouch: true, isMobile: true, deviceScaleFactor: 2, colorScheme: theme, reducedMotion: "reduce" });
    const page = await context.newPage();
    const questions = buildQuestions(ENTRIES, { prepared: false }).map((q, i) => (i === 0 ? { ...q, crop } : q));
    await page.route(`${ORIGIN}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/app.js") return route.fulfill({ contentType: "text/javascript", body: assets.js });
      if (path === "/app.css") return route.fulfill({ contentType: "text/css", body: assets.css });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><link rel="stylesheet" href="/app.css"><script>window.__questions=${JSON.stringify(questions)};window.__saves=${JSON.stringify(saves)};window.__sent=[];window.__result="FILLED"</script></head><body class="bg-page text-ink"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
      });
    });
    await page.goto(`${ORIGIN}/`);
    await page.getByText("1 of 7").waitFor();
    return { context, page };
  }

  const shot = async (page: Page, name: string) => void (SHOTS && (await page.screenshot({ path: join(SHOTS, `${name}.png`) })));
  const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent);
  /** Every button and field on screen is a comfortable target, and nothing scrolls sideways. */
  async function expectRoomy(page: Page) {
    const small = await page.evaluate(() =>
      Array.from(document.querySelectorAll("button, input:not([type=checkbox]), textarea, a"), (el) => ({ text: (el.textContent || el.getAttribute("aria-label") || el.tagName).slice(0, 30), h: el.getBoundingClientRect().height }))
        .filter((x) => x.h > 0 && x.h < 48));
    expect(small).toEqual([]);
    expect(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= window.innerWidth)).toBe(true);
    const bar = await page.locator('nav[aria-label="Questions"]').boundingBox();
    if (bar) expect(Math.round(bar.y + bar.height)).toBeLessThanOrEqual(page.viewportSize()!.height);
  }

  it("answers one question per screen, saves as it goes, and Back works", async () => {
    const { context, page } = await start();
    await expectRoomy(page);
    await shot(page, "1-yesno-light");
    await page.getByRole("button", { name: "Enlarge the picture of the form" }).tap();
    await shot(page, "2-crop-large");
    await page.getByRole("button", { name: "Close" }).tap();

    await page.getByRole("button", { name: "Yes", exact: true }).tap();
    await page.getByText("2 of 7").waitFor();
    await expectRoomy(page);
    await shot(page, "3-many-options");
    await page.getByLabel("Search the options").fill("location 37");
    expect(await page.getByRole("group").getByRole("button").count()).toBe(1);

    await page.goBack();
    await page.getByText("1 of 7").waitFor();
    expect(await page.getByRole("button", { name: "Yes", exact: true }).getAttribute("aria-pressed")).toBe("true");
    await page.getByRole("button", { name: "Next" }).tap();
    await page.getByRole("button", { name: "Skip for now" }).tap();

    await page.getByText("3 of 7").waitFor();
    await shot(page, "4-long-question");
    const box = page.getByRole("textbox");
    expect(await box.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await box.fill("I moved a queue while it was live.");
    await page.getByRole("button", { name: "Save" }).tap();
    await page.getByText("4 of 7").waitFor();
    expect(await page.locator('input[type="date"]').count()).toBe(1);
    await page.getByRole("button", { name: "Skip for now" }).tap();

    await page.getByLabel("Docker").check();
    await page.getByLabel("Terraform").check();
    await shot(page, "5-multi");
    await page.getByRole("button", { name: "Save" }).tap();

    await page.getByText("6 of 7").waitFor();
    await shot(page, "6-consent");
    expect((await sent(page)).filter((s) => (s as string[])[0] === "consent")).toEqual([]);
    await page.getByRole("button", { name: "I agree - tick this box" }).tap();
    await page.getByText("7 of 7").waitFor();
    expect(await page.getByRole("heading", { level: 2 }).textContent()).toBe(LONG);
    await shot(page, "7-long-blocked");
    expect(await page.getByRole("link", { name: "Open live view" }).getAttribute("href")).toBe("/applications/a/live?view=browser");
    expect(await sent(page)).toEqual([
      ["fix", ENTRIES[0]!.label, ["Yes"]],
      ["fix", ENTRIES[2]!.label, ["I moved a queue while it was live."]],
      ["fix", ENTRIES[4]!.label, ["Docker", "Terraform"]],
      ["consent", ENTRIES[5]!.label, CONSENT],
    ]);
    await page.getByRole("button", { name: "Skip for now" }).tap();
    await page.getByRole("heading", { name: "3 left to answer" }).waitFor();
    await shot(page, "8-end-skipped");
    await context.close();
  }, 90_000);

  it("remembers an answer only when the user ticks the box", async () => {
    const saves = { [ENTRIES[0]!.label]: { gap: true } };
    for (const tick of [false, true]) {
      const { context, page } = await start("light", undefined, saves);
      await page.getByText("Not in your profile yet").waitFor();
      const box = page.getByRole("checkbox", { name: "Save this for next time?" });
      expect(await box.isChecked()).toBe(false);
      if (tick) await box.check();
      await page.getByRole("button", { name: "Yes", exact: true }).tap();
      await page.getByText("2 of 7").waitFor();
      expect(await sent(page)).toEqual([["fix", ENTRIES[0]!.label, ["Yes"]], ...(tick ? [["save", ENTRIES[0]!.label, ["Yes"], false]] : [])]);
      await context.close();
    }
  }, 60_000);

  it("says when an answer could not be saved and stays put", async () => {
    const { context, page } = await start("dark");
    await shot(page, "9-yesno-dark");
    await page.evaluate(() => Object.assign(window, { __result: "FAILED" }));
    await page.getByRole("button", { name: "No", exact: true }).tap();
    await page.getByRole("alert").waitFor();
    expect(await page.getByText("1 of 7").count()).toBe(1);
    await shot(page, "10-failed-dark");
    await context.close();
  }, 30_000);

  it("fits a small phone, also with the keyboard taking half of it", async () => {
    const { context, page } = await start("light", { width: 375, height: 667 });
    await expectRoomy(page);
    await shot(page, "11-small");
    await page.getByRole("button", { name: "Skip for now" }).tap();
    await page.getByRole("button", { name: "Skip for now" }).tap();
    await page.getByText("3 of 7").waitFor();
    // What visualViewport reports with the keyboard up.
    await page.setViewportSize({ width: 375, height: 340 });
    await page.getByRole("textbox").tap();
    await page.getByRole("textbox").fill("Typing");
    const field = (await page.getByRole("textbox").boundingBox())!;
    const bar = (await page.locator('nav[aria-label="Questions"]').boundingBox())!;
    expect(bar.y + bar.height).toBeLessThanOrEqual(341);
    expect(field.y).toBeLessThan(bar.y);
    await shot(page, "12-keyboard");
    await context.close();
  }, 30_000);
});
