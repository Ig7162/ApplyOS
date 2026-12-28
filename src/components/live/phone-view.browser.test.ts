/**
 * The phone live view in a real Chrome with touch emulation: the real LiveViewer and the real noVNC, talking to a fake
 * RFB server inside the page that draws a form and records every message. Server Actions are stubbed. Skipped where no
 * Chrome is installed (set CHROME_PATH). PHONE_SHOTS=<dir> also saves screenshots.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RfbClientFilter } from "@/gateway/rfb-filter";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SHOTS = process.env.PHONE_SHOTS;
const ORIGIN = "https://app.example.test";
/** The waiting field, in the fake remote screen's pixels. */
const FIELD = { x: 300, y: 420, width: 420, height: 40 };

const STUBS: Record<string, string> = {
  "@/app/applications/[id]/live/actions": `
    const status = () => ({ status: window.__status, failureCode: null, humanActionReason: "UNKNOWN_FIELD", humanActionDetail: null, requiredLeft: 2, needs: ["Graduation date", "Cover note"] });
    export const getLiveStatusAction = async () => status();
    export const issueViewerTokenAction = async (id, scope) => { window.__tokens.push(scope); return { ok: true, url: "wss://gateway.example.test/live/a", token: "t", scope }; };
    export const sendRunSignalAction = async (id, kind) => { window.__signals.push(kind); return { ok: true }; };`,
  "@/app/applications/[id]/ready/actions": `export const submitNowAction = async () => ({ ok: true, at: "t" }); export const submitProgressAction = async () => null;`,
  "@/app/applications/[id]/live/focus-actions": `
    export const focusFieldAction = async (id, label) => { window.__focused.push(label); return { ok: true, at: label }; };
    export const getFocusResultAction = async (id, at) => at === "Graduation date"
      ? { status: "FOUND", rect: ${JSON.stringify(FIELD)}, password: false }
      : { status: "NOT_FOUND" };`,
  "@/app/applications/[id]/live/inline-fix-actions": `export const getInlineFixStateAction = async () => "PENDING"; export const submitInlineFixAction = async () => ({ ok: false, error: "" });`,
  "next/navigation": `export const useRouter = () => ({ refresh() {} }); export const useSearchParams = () => new URLSearchParams(); export const usePathname = () => "/";`,
  "next/link": `import { createElement } from "react"; export default function Link(props) { return createElement("a", props); }`,
};

const ENTRY = `
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { LiveViewer } from "@/components/live/live-viewer";
import { RunStepsProvider } from "@/components/live/run-steps";
createRoot(document.getElementById("root")).render(
  h(RunStepsProvider, { applicationId: "a", initial: [], snapshots: {}, live: false },
    h(LiveViewer, { applicationId: "a", header: { company: "Northwind", role: "Software Engineer, New Grad", ats: "Greenhouse" },
      initial: { status: window.__status, failureCode: null, humanActionReason: "UNKNOWN_FIELD", humanActionDetail: null, requiredLeft: 2, needs: ["Graduation date", "Cover note"] } })));
`;

/** A WebSocket that is an RFB 3.8 server: 1280x800, one picture of a form, and a record of what the client says. */
const FAKE_SERVER = `
window.__status = "AWAITING_HUMAN"; window.__tokens = []; window.__signals = []; window.__focused = [];
window.__pointer = []; window.__keys = []; window.__bytes = [];
function picture() {
  const c = document.createElement("canvas"); c.width = 1280; c.height = 800;
  const g = c.getContext("2d");
  g.fillStyle = "#e7e7ea"; g.fillRect(0, 0, 1280, 800);
  g.fillStyle = "#cfd0d6"; g.fillRect(0, 0, 1280, 80);
  g.fillStyle = "#333"; g.font = "18px sans-serif"; g.fillText("job-boards.greenhouse.io/northwind", 120, 48);
  g.fillStyle = "#fff"; g.fillRect(260, 80, 760, 720);
  g.fillStyle = "#111"; g.font = "bold 34px sans-serif"; g.fillText("Apply for this job", 300, 140);
  [["First name", 200, "Alex"], ["Email", 300, "alex@example.com"], ["Graduation date *", 420, ""], ["Cover note", 540, ""], ["LinkedIn", 660, ""]].forEach(([label, y, value]) => {
    g.fillStyle = "#222"; g.font = "18px sans-serif"; g.fillText(label, 300, y - 10);
    g.strokeStyle = "#888"; g.lineWidth = 2; g.strokeRect(300, y, 420, 40);
    g.fillText(value, 312, y + 26);
  });
  return g.getImageData(0, 0, 1280, 800).data;
}
window.WebSocket = class {
  constructor() { window.__bytes = []; this.binaryType = "arraybuffer"; this.protocol = "binary"; this.readyState = "connecting"; this.stage = 0; this.pending = [];
    this.onopen = null; this.onmessage = null; this.onerror = null; this.onclose = null;
    setTimeout(() => { this.readyState = "open"; this.onopen && this.onopen({}); this.say(Array.from("RFB 003.008\\n", (c) => c.charCodeAt(0))); }, 10); }
  say(bytes) { setTimeout(() => this.onmessage && this.onmessage({ data: new Uint8Array(bytes).buffer }), 5); }
  close() { this.readyState = "closed"; setTimeout(() => this.onclose && this.onclose({ code: 1000, reason: "", wasClean: true }), 5); }
  send(data) {
    const chunk = Array.from(new Uint8Array(data.buffer ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data));
    window.__bytes.push(...chunk);
    if (this.stage === 0) { this.stage = 1; return this.say([1, 1]); }
    if (this.stage === 1) { this.stage = 2; return this.say([0, 0, 0, 0]); }
    if (this.stage === 2) { this.stage = 3;
      return this.say([5, 0, 3, 32, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0, 0, 0, 0, 4, 116, 101, 115, 116]); }
    this.pending.push(...chunk);
    const q = this.pending;
    while (q.length) {
      const t = q[0];
      const size = t === 0 ? 20 : t === 2 ? (q.length < 4 ? Infinity : 4 + 4 * ((q[2] << 8) | q[3])) : t === 3 ? 10 : t === 4 ? 8 : t === 5 ? 6 : t === 150 ? 10 : 1;
      if (q.length < size) return;
      const m = q.splice(0, size);
      if (t === 5) window.__pointer.push({ mask: m[1], x: (m[2] << 8) | m[3], y: (m[4] << 8) | m[5] });
      if (t === 4) window.__keys.push({ down: m[1], keysym: ((m[4] << 24) | (m[5] << 16) | (m[6] << 8) | m[7]) >>> 0 });
      if (t === 3 && !this.drawn) { this.drawn = true;
        const head = [0, 0, 0, 1, 0, 0, 0, 0, 5, 0, 3, 32, 0, 0, 0, 0];
        const all = new Uint8Array(head.length + 1280 * 800 * 4); all.set(head); all.set(picture(), head.length);
        setTimeout(() => this.onmessage({ data: all.buffer }), 5); }
    }
  }
};
`;

async function bundle(): Promise<{ js: string; css: string }> {
  const load = createRequire(join(ROOT, "node_modules/.pnpm/node_modules/x.js"));
  // Not a direct dependency (it comes with vite), so only what is used here is typed.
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
  // The app's own styles, so sizes and both themes are the real ones.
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

describe.skipIf(!executablePath)("the live view on a phone", () => {
  let browser: Browser;
  let assets: { js: string; css: string };

  beforeAll(async () => {
    assets = await bundle();
    browser = await chromium.launch({ executablePath: executablePath!, args: ["--no-sandbox"] });
  }, 120_000);
  afterAll(async () => void (await browser?.close()));

  async function open(theme: "light" | "dark" = "light"): Promise<{ context: BrowserContext; page: Page; cdp: CDPSession }> {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3, colorScheme: theme });
    const page = await context.newPage();
    // "Take control" asks first: the site's own Submit is there.
    page.on("dialog", (d) => void d.accept());
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route(`${ORIGIN}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/app.js") return route.fulfill({ contentType: "text/javascript", body: assets.js });
      if (path === "/app.css") return route.fulfill({ contentType: "text/css", body: assets.css });
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><link rel="stylesheet" href="/app.css"><script>${FAKE_SERVER}</script></head><body class="bg-page text-ink"><main id="root" style="padding:12px"></main><script type="module" src="/app.js"></script></body></html>`,
      });
    });
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => (window as unknown as { __tokens: string[] }).__tokens.length > 0, null, { timeout: 15_000 }).catch(() => {
      throw new Error(`the viewer did not start: ${errors.join("; ")}`);
    });
    return { context, page, cdp: await context.newCDPSession(page) };
  }

  const shot = async (page: Page, name: string) => void (SHOTS && (await page.screenshot({ path: join(SHOTS, `${name}.png`) })));
  const read = <T>(page: Page, name: string) => page.evaluate((n) => (window as unknown as Record<string, unknown>)[n], name) as Promise<T>;
  const clearSent = (page: Page) => page.evaluate(() => Object.assign(window, { __pointer: [], __keys: [] }));
  type Sent = { mask: number; x: number; y: number };
  /** Where the zoomed picture is, in page pixels. */
  const picture = (page: Page) => page.locator('[aria-label="Live browser"]').boundingBox().then((b) => ({ ...b!, scale: b!.width / 1280 }));
  const screenPoint = async (page: Page, x: number, y: number) => {
    const p = await picture(page);
    return { x: p.x + x * p.scale, y: p.y + y * p.scale };
  };

  type Finger = { x: number; y: number; id: number };
  const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", points: Finger[]) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  async function drag(cdp: CDPSession, from: { x: number; y: number }, dx: number, dy: number) {
    await touch(cdp, "touchStart", [{ ...from, id: 1 }]);
    for (let i = 1; i <= 12; i += 1) await touch(cdp, "touchMove", [{ x: from.x + (dx * i) / 12, y: from.y + (dy * i) / 12, id: 1 }]);
    await touch(cdp, "touchEnd", []);
  }
  const settle = (page: Page) => page.waitForTimeout(250);

  async function takeControl(page: Page) {
    const open = page.getByRole("dialog");
    await ((await open.count()) > 0 ? open : page).getByRole("button", { name: "Take control" }).first().tap();
    await page.getByRole("button", { name: "Keyboard" }).waitFor();
    await page.getByText("1 of 2 · Graduation date").waitFor();
    await page.waitForTimeout(600);
  }

  /** The middle of the field, tapped, arrives at that remote pixel. */
  async function expectExactTap(page: Page) {
    await clearSent(page);
    const centre = { x: FIELD.x + FIELD.width / 2, y: FIELD.y + FIELD.height / 2 };
    const at = await screenPoint(page, centre.x, centre.y);
    await page.touchscreen.tap(at.x, at.y);
    await settle(page);
    const sent = await read<Sent[]>(page, "__pointer");
    expect(sent.map((s) => s.mask)).toEqual([0, 1, 0]);
    expect(Math.abs(sent[1]!.x - centre.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(sent[1]!.y - centre.y)).toBeLessThanOrEqual(2);
  }

  it("opens full screen zoomed on the waiting field, and taps, drags, pinches and types exactly", async () => {
    const { context, page, cdp } = await open();
    await page.getByRole("button", { name: "Open live view full screen" }).waitFor();
    await page.waitForTimeout(500);
    await shot(page, "light-inline");
    // Automatic connections only watch.
    expect(await read<string[]>(page, "__tokens")).toEqual(["VIEW"]);

    await takeControl(page);
    expect(await read<string[]>(page, "__tokens")).toEqual(["VIEW", "CONTROL"]);
    expect(await read<string[]>(page, "__focused")).toEqual(["Graduation date"]);
    const zoomed = await picture(page);
    expect(zoomed.scale).toBeGreaterThanOrEqual(0.74);
    const stage = (await page.getByTestId("touch-layer").boundingBox())!;
    const field = await screenPoint(page, FIELD.x + FIELD.width / 2, FIELD.y + FIELD.height / 2);
    expect(Math.abs(field.x - (stage.x + stage.width / 2))).toBeLessThan(3);
    // The whole screen fits this tall stage at that zoom, so up and down it is centred instead.
    expect(field.y).toBeGreaterThan(stage.y);
    expect(field.y).toBeLessThan(stage.y + stage.height);
    await shot(page, "light-control");
    await expectExactTap(page);

    const middle = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    // A drag pans: the picture moves, nothing is clicked.
    await clearSent(page);
    const before = await picture(page);
    await drag(cdp, middle, 60, 40);
    await settle(page);
    const panned = await picture(page);
    expect(panned.x - before.x).toBeGreaterThan(30);
    expect((await read<Sent[]>(page, "__pointer")).filter((s) => s.mask !== 0)).toEqual([]);

    // Held: nothing at all.
    await clearSent(page);
    await touch(cdp, "touchStart", [{ ...middle, id: 1 }]);
    await page.waitForTimeout(800);
    await touch(cdp, "touchEnd", []);
    await settle(page);
    expect(await read<Sent[]>(page, "__pointer")).toEqual([]);

    // Past the bottom edge the same drag scrolls the remote page.
    await clearSent(page);
    for (let i = 0; i < 3; i += 1) await drag(cdp, { x: middle.x, y: stage.y + stage.height - 30 }, 0, -(stage.height - 80));
    await settle(page);
    const wheel = await read<Sent[]>(page, "__pointer");
    expect(wheel.some((s) => s.mask === 16)).toBe(true);
    expect(wheel.filter((s) => s.mask !== 0 && s.mask !== 16)).toEqual([]);

    // Pinch out, then back in: zoom changes, nothing is clicked, and a tap is still exact.
    await page.getByRole("button", { name: "More" }).last().tap();
    await page.getByRole("button", { name: "Go to the field again" }).tap();
    await page.waitForTimeout(900);
    await clearSent(page);
    const start = (await picture(page)).scale;
    const pair = (gap: number): Finger[] => [{ x: middle.x - gap, y: middle.y, id: 1 }, { x: middle.x + gap, y: middle.y, id: 2 }];
    await touch(cdp, "touchStart", pair(100).slice(0, 1));
    await touch(cdp, "touchStart", pair(100));
    for (let gap = 92; gap >= 60; gap -= 8) await touch(cdp, "touchMove", pair(gap));
    await touch(cdp, "touchEnd", []);
    await settle(page);
    expect((await picture(page)).scale).toBeLessThan(start * 0.8);
    expect(await read<Sent[]>(page, "__pointer")).toEqual([]);
    // The page itself never zoomed.
    expect(await page.evaluate(() => window.visualViewport!.scale)).toBe(1);
    await expectExactTap(page);

    // Typing: a text box in the dock, keystrokes to the remote, never Enter.
    await page.getByRole("button", { name: "Keyboard" }).tap();
    const box = page.getByLabel("Text to type into the selected field");
    expect(await box.evaluate((e) => [document.activeElement === e, getComputedStyle(e).fontSize, e.getAttribute("autocapitalize"), e.getAttribute("autocomplete")])).toEqual([true, "16px", "none", "off"]);
    await clearSent(page);
    await box.fill("May 2027");
    await box.press("Enter");
    await settle(page);
    const typed = (await read<{ down: number; keysym: number }[]>(page, "__keys")).filter((k) => k.down).map((k) => String.fromCharCode(k.keysym)).join("");
    expect(typed).toBe("May 2027");
    expect(await box.inputValue()).toBe("");
    await shot(page, "light-typing");

    // A field that is not there says so; nothing moves.
    const held = await picture(page);
    await page.getByRole("button", { name: "Close", exact: true }).tap();
    await page.getByRole("button", { name: "Next" }).tap();
    await page.getByText("2 of 2 · Cover note").waitFor();
    await page.getByText("Couldn't find this field on the page. Scroll to find it.").waitFor();
    expect((await picture(page)).scale).toBeCloseTo(held.scale, 3);
    await shot(page, "light-not-found");

    // Sideways: still full screen, still exact.
    await page.setViewportSize({ width: 844, height: 390 });
    await page.getByRole("button", { name: "Previous" }).tap();
    await page.waitForTimeout(900);
    await expectExactTap(page);
    await shot(page, "light-landscape");

    // Everything the browser sent passes the gateway's filter; view-only drops the input.
    const bytes = Buffer.from(await read<number[]>(page, "__bytes"));
    const run = async (mode: "VIEW" | "CONTROL") => {
      let forwarded = 0;
      const filter = new RfbClientFilter({ getMode: () => mode, onInputForwarded: () => (forwarded += 1) });
      filter.resume();
      await new Promise<void>((resolve, reject) => filter.write(bytes, (e) => (e ? reject(e) : resolve())));
      return forwarded;
    };
    expect(await run("CONTROL")).toBeGreaterThan(10);
    expect(await run("VIEW")).toBe(0);

    // One tap out.
    await page.getByRole("button", { name: "Close live view" }).tap();
    expect(await page.getByRole("dialog").count()).toBe(0);
    await context.close();
  }, 90_000);

  it("looks right in the dark, and only watches until Take control", async () => {
    const { context, page } = await open("dark");
    await page.waitForTimeout(700);
    await shot(page, "dark-inline");
    await page.getByRole("button", { name: "Open live view full screen" }).tap();
    await page.getByText("1 of 2 · Graduation date").waitFor();
    await page.waitForTimeout(900);
    await shot(page, "dark-watching");
    await clearSent(page);
    const at = await screenPoint(page, FIELD.x + 50, FIELD.y + 20);
    await page.touchscreen.tap(at.x, at.y);
    await settle(page);
    expect(await read<Sent[]>(page, "__pointer")).toEqual([]);
    expect(await read<string[]>(page, "__tokens")).toEqual(["VIEW"]);
    await takeControl(page);
    await page.getByRole("button", { name: "Keyboard" }).tap();
    await shot(page, "dark-typing");
    // A short window, as with the keyboard open in landscape: the picture keeps the room.
    await page.setViewportSize({ width: 844, height: 220 });
    await page.waitForTimeout(500);
    expect((await page.getByTestId("touch-layer").boundingBox())!.height).toBeGreaterThan(80);
    await shot(page, "dark-landscape-keyboard");
    await page.setViewportSize({ width: 844, height: 390 });
    await page.getByRole("button", { name: "Close", exact: true }).tap();
    await page.getByRole("button", { name: "More" }).last().tap();
    await shot(page, "dark-landscape-menu");
    await context.close();
  }, 90_000);
});
