/**
 * The daily-use pieces at a phone's width in a real Chrome, with the app's own CSS: nothing spills sideways, what is
 * tapped is tall enough, and the keyboard ways in work. Skipped where no Chrome is installed.
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const ORIGIN = "https://app.example.test";

const STUBS: Record<string, string> = {
  "@/app/review/today-actions": `export const dismissChecklistAction = ""; export const markVisitAction = async () => {};`,
  "@/app/review/questions/actions": `export const answerDeckAction = async () => ({ ok: false, error: "x" }); export const getDeckProgressAction = async () => ({ finishing: 0, ready: 0, submitted: 0 }); export const tickDeckAction = answerDeckAction;`,
  "@/app/applications/[id]/live/inline-fix-actions": `export const getInlineFixStateAction = async () => "PENDING"; export const submitInlineFixAction = async () => ({ ok: false });`,
  "@/app/applications/[id]/live/save-profile-actions": `export const saveToProfileAction = async () => ({});`,
  "next/navigation": `const router = { refresh() {}, push(h) { window.__pushed.push(h); }, replace() {} }; export const useRouter = () => router; export const usePathname = () => "/applications/x/ready";`,
  "next/link": `import { createElement } from "react"; export default function Link(props) { return createElement("a", props); }`,
};

const ENTRY = `
import { createElement as h, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { SinceLine, DoneForToday, FirstWeekList } from "@/components/today/today-notes";
import { DetailList } from "@/components/details/detail-list";
import { SprintRunner } from "@/components/sprint/sprint-runner";
import { SprintStrip } from "@/components/sprint/sprint-strip";
import { SearchBox, SearchTrigger } from "@/components/search/search-box";
import { QuestionDeck } from "@/components/review/question-deck";
import { sinceItems, firstWeek } from "@/domain/today";

const LONG = "A very long company name that keeps going and going Incorporated International";
const steps = [
  { id: "ready:a", kind: "ready", title: "Submit " + LONG, detail: "Senior Platform Reliability Engineer · closing soon", href: "/applications/a/ready", minutes: 2, refs: ["a"] },
  { id: "ready:b", kind: "ready", title: "Submit Bravo", detail: "Engineer", href: "/applications/b/ready", minutes: 2, refs: ["b"] },
];
const screens = {
  today: () => h(Fragment, null,
    h(SinceLine, { items: sinceItems({ matches: 120, filled: 31, needsYou: 14, failed: 12 }) }),
    h(DoneForToday, { done: { submitted: 3, filled: 5, added: 12 }, running: 2 }),
    h(FirstWeekList, { list: firstWeek({ resume: true, basics: false, search: false, queued: false, reviewed: false, alerts: false }) })),
  details: () => h(DetailList, { rows: [{ label: "LinkedIn", value: "https://www.linkedin.com/in/" + "a".repeat(90) }, { label: "Email", value: "someone.with.a.long.address@university.example.edu" }] }),
  sprint: () => h(Fragment, null, h(SprintStrip), h(SprintRunner, { fresh: steps, live: { cards: [], apps: ["a", "b"] }, start: false })),
  search: () => h(Fragment, null, h(SearchTrigger, { compact: true, className: "flex min-h-11 min-w-11 items-center justify-center" }), h(SearchBox)),
  deck: () => h(QuestionDeck, { view: { walls: [], finishing: 0, demo: false, cards: [{ id: "a", type: "answer", title: "What is your favorite editor?", input: "text", options: [], mixed: false, wordings: [], reach: "Finishes 1 job: " + LONG, scope: "later", keeps: "Kept.", chips: ["Figma", "w".repeat(120)] }] } }),
};
window.__show = (name) => createRoot(document.getElementById("root")).render(screens[name]());
`;

async function bundle(): Promise<string> {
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
  return built.outputFiles[0]!.text;
}

/** The app's stylesheet for just the classes on the page. */
async function styles(classes: string[]): Promise<string> {
  const { compile } = await import("tailwindcss");
  const sheet = createRequire(join(ROOT, "package.json")).resolve("tailwindcss/index.css");
  const compiled = await compile(readFileSync(join(ROOT, "src/app/globals.css"), "utf8"), {
    base: ROOT,
    loadStylesheet: async () => ({ base: dirname(sheet), path: sheet, content: readFileSync(sheet, "utf8") }),
  });
  return compiled.build(classes);
}

describe.skipIf(!executablePath)("daily-use pieces on a phone", () => {
  let browser: Browser;
  let js = "";
  let shot = 0;
  beforeAll(async () => {
    js = await bundle();
    browser = await chromium.launch({ executablePath: executablePath!, args: ["--no-sandbox"] });
  }, 120_000);
  afterAll(async () => void (await browser?.close()));

  async function show(name: string, width = 375): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 720 } });
    await page.route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/app.js") return route.fulfill({ contentType: "text/javascript", body: js });
      if (pathname === "/api/search") return route.fulfill({ contentType: "application/json", body: JSON.stringify([{ group: "Applications", href: "/applications/z/live", title: "Engineer", detail: "Zeta" }]) });
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><meta name="viewport" content="width=device-width"><body><script>window.__pushed=[]</script><div id="root"></div><script type="module" src="/app.js"></script></body>` });
    });
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => "__show" in window);
    await page.evaluate((n) => (window as unknown as { __show(n: string): void }).__show(n), name);
    await page.locator("#root *").first().waitFor({ state: "attached" });
    return page;
  }

  async function check(page: Page) {
    const classes = await page.evaluate(() => [...new Set([...document.querySelectorAll("[class]")].flatMap((e) => [...e.classList]))]);
    await page.addStyleTag({ content: await styles(classes) });
    // `SHOTS=<dir>` saves what was checked, to look at.
    if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${++shot}.png`) });
    const found = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      low: [...document.querySelectorAll<HTMLElement>("button, a, summary")]
        .filter((e) => e.getClientRects().length > 0 && !e.closest("dialog:not([open])"))
        .filter((e) => e.getBoundingClientRect().height < 43.5)
        .map((e) => e.textContent ?? e.getAttribute("aria-label") ?? ""),
    }));
    expect(found.width).toBeLessThanOrEqual(375);
    expect(found.low).toEqual([]);
  }

  it.each(["today", "details", "sprint", "deck"])("%s fits and can be tapped", async (name) => {
    const page = await show(name);
    await page.getByRole(name === "today" ? "heading" : "button").first().waitFor();
    await check(page);
    await page.close();
  });

  it("search opens from the button and the keyboard, and Enter goes to the marked result", async () => {
    const page = await show("search");
    await page.getByRole("button", { name: "Search" }).click();
    const box = page.getByRole("combobox");
    await box.waitFor();
    await box.fill("zet");
    await page.getByRole("option", { name: /Zeta/ }).waitFor();
    await check(page);
    await box.press("Enter");
    expect(await page.evaluate(() => (window as unknown as { __pushed: string[] }).__pushed)).toEqual(["/applications/z/live"]);
    await page.keyboard.press("Control+k");
    await box.waitFor();
    expect(await box.inputValue()).toBe("");
    await box.press("ArrowDown");
    expect(await page.getByRole("option").nth(1).getAttribute("aria-selected")).toBe("true");
    await page.keyboard.press("Escape");
    await box.waitFor({ state: "hidden" });
    await page.close();
  });

  it("a reload keeps the ten minutes already under way", async () => {
    const page = await show("sprint");
    await page.getByRole("button", { name: "Skip" }).click();
    await page.getByText("Step 2 of 2").first().waitFor();
    await page.reload();
    await page.waitForFunction(() => "__show" in window);
    await page.evaluate(() => (window as unknown as { __show(n: string): void }).__show("sprint"));
    await page.getByText("Step 2 of 2").first().waitFor();
    await page.close();
  });

  it("a number key fills the box with that saved answer, and nothing is sent", async () => {
    const page = await show("deck", 1100);
    const input = page.getByRole("textbox");
    await input.waitFor();
    await page.keyboard.press("1");
    expect(await input.inputValue()).toBe("Figma");
    expect(await page.getByRole("button", { name: "Save" }).isEnabled()).toBe(true);
    await page.close();
  });
});
