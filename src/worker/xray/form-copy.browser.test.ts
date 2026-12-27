import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listFormCopies } from "@/db/form-copies";
import { candidateProfiles } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import type { PageLike } from "../automation/types";
import { copyFormPage, createFormKeeper } from "./form-copy";
import { lookAtForm } from "./look";

/** Capturing a form on a real Chrome DOM, over imitation pages. No network. Skipped without Chrome. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));
const KNOWN = { identity: ["Zelda Quimby", "zelda@example.test"], place: [] };
const URL_ = "https://careers.example.test/apply";

const FORM = `<!doctype html><title>Apply</title><style>.c{position:relative;height:30px}.c input{opacity:0;position:absolute;left:0;top:0;width:20px;height:20px}
.c span{position:absolute;left:0;top:0;width:20px;height:20px;border:1px solid}.req::after{content:"*"}</style><main>
<form action="/send?token=SECRET1"><input type="hidden" name="csrf" value="SECRET2">
<label for="f" class="req">First name</label><input id="f" value="SECRET3">
<label for="s">Shift *</label><select id="s" required><option value="">Select...</option><option value="1">Days</option></select>
<div class="c"><input type="checkbox" id="c"><span></span><label for="c" style="margin-left:30px">I agree</label></div>
<my-box></my-box><p>Questions? zelda@example.test</p><iframe src="/frame?k=SECRET4" style="height:10px"></iframe>
<button>Submit application</button></form></main>
<script>
  document.querySelector('my-box').attachShadow({ mode: 'open' }).innerHTML = '<label for="n">Nickname</label><input id="n">';
  window.writes = [];
  for (const t of ['input', 'change', 'submit', 'click', 'keydown', 'focusin']) document.addEventListener(t, () => window.writes.push(t), true);
  window.before = document.documentElement.outerHTML;
</script>`;

describe.skipIf(!executablePath)("form copy", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const open = async (body: string, url = URL_): Promise<Page> => {
    const page = await browser.newPage();
    await page.route("**/*", (r) => (r.request().isNavigationRequest() ? r.fulfill({ contentType: "text/html; charset=utf-8", body }) : r.abort()));
    await page.goto(url);
    return page;
  };

  it("reads without touching, keeps no value, and replays shadow DOM and a covered checkbox", { timeout: 90_000 }, async () => {
    const page = await open(FORM);
    const copy = (await copyFormPage(page as unknown as PageLike, KNOWN))!;
    expect(await page.evaluate(() => (window as unknown as { writes: string[] }).writes)).toEqual([]);
    expect(copy.host).toBe("careers.example.test");
    for (const gone of ["SECRET", "zelda@", "<script", "<style", "/send", "/frame"]) expect(copy.html).not.toContain(gone);
    expect(copy.html).toContain('<template shadowrootmode="open">');
    expect(copy.html).toContain('data-alib-frame="same-origin"');
    expect(copy.html).toContain("data-alib-star");

    const replay = await open(copy.html);
    const box = await replay.locator("#c").evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { opacity: getComputedStyle(e).opacity, onTop: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.tagName };
    });
    expect(box).toEqual({ opacity: "0", onTop: "SPAN" });
    expect(await replay.locator("#n").count()).toBe(1);
    expect(await replay.inputValue("#f")).toBe("");
    await replay.close();
    await page.close();
  });

  it("never copies a sign-in, a visible CAPTCHA or LinkedIn", { timeout: 90_000 }, async () => {
    for (const [body, url] of [
      ['<form><input type="password"></form>', URL_],
      ['<form><input></form><iframe src="https://www.google.com/recaptcha/api2/bframe" style="width:300px;height:300px"></iframe>', URL_],
      ["<form><input></form>", "https://www.linkedin.com/jobs/apply"],
    ] as const) {
      const page = await open(body, url);
      expect(await copyFormPage(page as unknown as PageLike, KNOWN)).toBeNull();
      await page.close();
    }
  });

  it("keeps one scrubbed copy of what a look read, and never throws", { timeout: 90_000 }, async () => {
    const db = await createTestDb();
    try {
      const { user, app } = await seedApplication(db.db, { jobUrl: URL_ });
      await db.db.update(candidateProfiles).set({
        resumeData: { schemaVersion: 1, basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] }, work: [], education: [], skills: [], certifications: [], projects: [] },
      });
      const lines: string[] = [];
      const log = { info: (o: object, m: string) => void lines.push(m + JSON.stringify(o)), warn: (o: object, m: string) => void lines.push(m + JSON.stringify(o)) };
      const keep = createFormKeeper({ db: db.db, keyring: null, log });
      const page = await open(FORM);
      const result = await lookAtForm(page as unknown as PageLike, URL_, { signal: new AbortController().signal, pollMs: 100, formWaitMs: 1500, settleMs: 100 });
      await keep(page as unknown as PageLike, { id: app.id, userId: user.id }, { coverage: "not_readable", code: "SIGN_IN", questions: [] });
      expect(await listFormCopies(db.db, user.id)).toEqual([]);
      await keep(page as unknown as PageLike, { id: app.id, userId: user.id }, result);
      await keep(page as unknown as PageLike, { id: app.id, userId: user.id }, result);
      const [copy, ...rest] = await listFormCopies(db.db, user.id);
      expect(rest).toEqual([]);
      expect(copy!.fields.map((f) => f.label)).toContain("Shift *");
      expect(copy!.html).not.toContain("SECRET");
      expect(lines.join("")).toContain("xray.form_copied");
      expect(lines.join("")).not.toContain("Nickname");
      await page.close();
      await keep(page as unknown as PageLike, { id: app.id, userId: user.id }, result);
      expect(lines.join("")).toContain("xray.form_copy_failed");
    } finally {
      await db.close();
    }
  });
});
