/**
 * The batch deck in a real Chrome: the real BatchDeck with Server Actions the test settles by hand. Skipped where no
 * Chrome is installed. Unstyled: this is about which card shows and what is sent.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const ORIGIN = "https://app.example.test";

// Each call waits in window.__calls until the test settles it.
const STUBS: Record<string, string> = {
  "@/app/review/batch/actions": `
    const call = (...args) => new Promise((resolve, reject) => window.__calls.push({ args, resolve, reject }));
    export const approveBatchAction = (id) => call("approve", id);
    export const discardBatchAction = (id) => call("discard", id);`,
  "@/app/review/actions": `export const openPreparedAction = "";`,
  "next/navigation": `const router = { refresh() { window.__refreshes++; }, push() {} }; export const useRouter = () => router;`,
  "next/link": `import { createElement } from "react"; export default function Link(props) { return createElement("a", props); }`,
};

const ENTRY = `
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { BatchDeck } from "@/components/review/batch-deck";
const root = createRoot(document.getElementById("root"));
window.__render = (ids, order = "morning") => root.render(h(BatchDeck, { key: order, cards: ids.map((id) => ({
  id, name: "Engineer at " + id, company: id, lead: { kind: "approve", savedAt: "t" }, body: "Form of " + id,
})) }));
window.__render(["Acme", "Bravo", "Cargo", "Delta"]);
`;

interface Call {
  args: string[];
  resolve(v: unknown): void;
  reject(e: unknown): void;
}
type Win = { __calls: Call[]; __refreshes: number; __render(ids: string[], order?: string): void };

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

describe.skipIf(!executablePath)("batch deck saves in the background", () => {
  let browser: Browser;
  let js = "";
  beforeAll(async () => {
    js = await bundle();
    browser = await chromium.launch({ executablePath: executablePath!, args: ["--no-sandbox"] });
  }, 120_000);
  afterAll(async () => void (await browser?.close()));

  async function start() {
    const page = await browser.newPage();
    await page.route(`${ORIGIN}/**`, (route) =>
      new URL(route.request().url()).pathname === "/app.js"
        ? route.fulfill({ contentType: "text/javascript", body: js })
        : route.fulfill({ contentType: "text/html", body: `<!doctype html><body><script>window.__calls=[];window.__refreshes=0</script><div id="root"></div><script type="module" src="/app.js"></script></body>` }));
    await page.goto(`${ORIGIN}/`);
    const shows = (company: string) => page.getByRole("article", { name: `Engineer at ${company}` }).waitFor({ timeout: 5000 });
    const sent = () => page.evaluate(() => (window as unknown as Win).__calls.map((c) => c.args.join(" ")));
    const render = (ids: string[], order?: string) => page.evaluate(([i, o]) => (window as unknown as Win).__render(i as string[], o as string | undefined), [ids, order] as const);
    const settle = (n: number, how: "ok" | "refused" | "throws") => page.evaluate(([i, h]) => {
      const c = (window as unknown as Win).__calls[i as number]!;
      if (h === "throws") c.reject(new Error("offline"));
      else c.resolve(h === "ok" ? { ok: true } : { ok: false, error: "It changed." });
    }, [n, how] as const);
    await shows("Acme");
    return { page, shows, sent, render, settle, looksGood: page.getByRole("button", { name: "Looks good" }) };
  }

  it("moves on at once, sends each press once, and keeps handled cards away through a refresh", async () => {
    const { page, shows, sent, render, settle, looksGood } = await start();
    await looksGood.click();
    await shows("Bravo");
    expect(await looksGood.isEnabled()).toBe(true);
    await page.keyboard.press("g");
    await shows("Cargo");
    await render(["Acme", "Bravo", "Cargo", "Delta"]);
    await render(["Acme", "Bravo", "Cargo", "Delta"], "oldest");
    await shows("Cargo");
    expect(await page.getByText("of 2").textContent()).toBe("Card 1 of 2");
    expect(await sent()).toEqual(["approve Acme", "approve Bravo"]);
    await settle(0, "ok");
    await settle(1, "ok");
    await shows("Cargo");
    await page.close();
  });

  it("brings a failed card back with its reason, leaving the user where they are", async () => {
    const { page, shows, settle, looksGood } = await start();
    await looksGood.click();
    await looksGood.click();
    await shows("Cargo");
    await settle(0, "refused");
    await page.getByRole("alert").filter({ hasText: "Acme: It changed." }).waitFor();
    await shows("Cargo");
    expect(await page.getByText("of 3").textContent()).toBe("Card 2 of 3");
    await settle(1, "throws");
    await page.getByRole("alert").filter({ hasText: "Bravo: Couldn't reach ApplyOS. Try again." }).waitFor();
    await shows("Cargo");
    expect(await page.evaluate(() => (window as unknown as Win).__refreshes)).toBe(2);
    await page.getByRole("button", { name: "Dismiss the message about Bravo" }).click();
    expect(await page.getByRole("alert").count()).toBe(1);
    await page.close();
  });

  it("asks before discarding, then moves on; a failed last card returns from the empty list", async () => {
    const { page, shows, sent, render, settle } = await start();
    await render(["Acme"]);
    page.once("dialog", (d) => void d.dismiss());
    await page.keyboard.press("d");
    await shows("Acme");
    expect(await sent()).toEqual([]);
    page.once("dialog", (d) => void d.accept());
    await page.keyboard.press("d");
    await page.getByText("Nothing left to review.").waitFor();
    await settle(0, "refused");
    await shows("Acme");
    await page.getByRole("alert").filter({ hasText: "Acme: Couldn't discard it." }).waitFor();
    // Discarded for real, then undone: the card is shown again.
    page.once("dialog", (d) => void d.accept());
    await page.keyboard.press("d");
    await settle(1, "ok");
    await render([]);
    await page.getByText("Nothing left to review.").waitFor();
    await render(["Acme"]);
    await shows("Acme");
    expect(await sent()).toEqual(["discard Acme", "discard Acme"]);
    await page.close();
  });
});
