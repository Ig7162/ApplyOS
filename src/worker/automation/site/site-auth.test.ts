import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PageLike } from "../types";
import * as pages from "./fixtures";
import { createSiteAccountOnPage, identifyOnSite, lookAtSiteWall, signInToSite, wallOffered, type SiteLook } from "./site-auth";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p): p is string => Boolean(p) && existsSync(p as string));
const HOST = "careers.acme.com";
const creds = { email: "me@example.com", password: "Sentinel-Passw0rd!23" };

const look: SiteLook = { mode: "SIGN_IN", emails: 1, submits: 1, switches: 1, others: 0, foreignAction: false, boxes: [], maxLength: 0, error: false, exists: false, verify: false, captcha: false };

describe("when a card is offered", () => {
  it.each([
    [{ mode: "CREATE" as const }, "generic" as const, false, "CREATE"],
    [{}, "generic" as const, false, "SIGN_IN"],
    [{ switches: 0 }, "generic" as const, true, "SIGN_IN"],
    [{ mode: "IDENTIFY" as const }, "oracle" as const, false, "IDENTIFY"],
    [{ mode: "IDENTIFY" as const }, "icims" as const, false, "IDENTIFY"],
  ])("%o %s", (over, system, saved, want) => {
    expect(wallOffered({ ...look, ...over }, system, saved)).toBe(want);
  });

  it.each([
    [{ switches: 0 }, "generic" as const],
    [{ mode: "IDENTIFY" as const }, "generic" as const],
    [{}, "oracle" as const],
    [{ mode: "CREATE" as const }, "oracle" as const],
    [{ mode: "CREATE" as const, emails: 2 }, "generic" as const],
    [{ mode: "CREATE" as const, submits: 2 }, "generic" as const],
    [{ mode: "CREATE" as const, others: 1 }, "generic" as const],
    [{ mode: "CREATE" as const, foreignAction: true }, "generic" as const],
    [{ mode: "UNKNOWN" as const }, "generic" as const],
    [{ mode: "NONE" as const }, "generic" as const],
  ])("not for %o %s", (over, system) => {
    expect(wallOffered({ ...look, ...over }, system, false)).toBeNull();
  });
});

function fake(url: string, over: Partial<SiteLook> = {}) {
  const fill = vi.fn(async () => {});
  const click = vi.fn(async () => {});
  const p = { url: () => url, evaluate: async () => ({ ...look, ...over }), locator: () => ({ fill, click, check: click }) } as unknown as PageLike;
  return { p, fill, click };
}
const wall = (p: PageLike, host = HOST) => ({ page: p, host, signal: new AbortController().signal, sleep: async () => {}, settle: async () => {} });

describe("the actor", () => {
  it.each(["https://evil.example.com/", "https://careers.acme.com.evil.com/", "https://www.careers.acme.com/", "http://careers.acme.com/", "https://careers.acme.com:444/"])(
    "types and presses nothing on %s",
    async (url) => {
      for (const mode of ["SIGN_IN", "CREATE", "IDENTIFY"] as const) {
        const { p, fill, click } = fake(url, { mode });
        const save = vi.fn(async () => creds);
        expect(await signInToSite(wall(p), creds)).toBe("UNAVAILABLE");
        expect(await createSiteAccountOnPage(wall(p), save, {})).toBe("UNAVAILABLE");
        expect(await identifyOnSite(wall(p), creds.email, {})).toBe("UNAVAILABLE");
        expect(save).not.toHaveBeenCalled();
        expect(fill).not.toHaveBeenCalled();
        expect(click).not.toHaveBeenCalled();
      }
    },
  );

  it("never lets a Playwright message out", async () => {
    const { p, fill } = fake(`https://${HOST}/`);
    fill.mockRejectedValue(new Error(`fill("${creds.password}") failed`));
    expect(await signInToSite(wall(p), creds)).toBe("UNAVAILABLE");
  });
});

describe.skipIf(!executablePath)("on imitation pages", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server"] });
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** One host serving `html` for every GET, and `after` for a POST. */
  async function open(html: string, after = pages.CHECK_EMAIL, url = `https://${HOST}/start`) {
    const context = await browser.newContext();
    const posts: string[] = [];
    await context.route("**/*", async (route) => {
      const posted = route.request().method() === "POST";
      if (posted) posts.push(route.request().postData() ?? "");
      await route.fulfill({ status: 200, contentType: "text/html", body: posted ? after : html });
    });
    const page: Page = await context.newPage();
    await page.goto(url);
    const p = page as unknown as PageLike;
    const ctx = { page: p, host: new URL(url).hostname, signal: new AbortController().signal, sleep: (ms: number) => page.waitForTimeout(ms), settle: () => page.waitForLoadState("load") };
    return { page: p, raw: page, ctx, posts, close: () => context.close() };
  }

  it("reads each supported page for what it is", async () => {
    for (const [html, mode] of [
      [pages.GENERIC_CREATE, "CREATE"], [pages.GENERIC_SIGN_IN, "SIGN_IN"], [pages.ORACLE_IDENTIFY, "IDENTIFY"],
      [pages.ICIMS_IDENTIFY, "IDENTIFY"], [pages.ICIMS_CREATE, "CREATE"], [pages.ICIMS_SIGN_IN, "SIGN_IN"],
      [pages.APPLICATION, "NONE"], [pages.CHECK_EMAIL, "NONE"],
    ] as const) {
      const s = await open(html);
      expect((await lookAtSiteWall(s.page))?.mode, mode).toBe(mode);
      await s.close();
    }
  });

  it("creates: saves before typing, ticks only the permitted terms box, posts once", async () => {
    const s = await open(pages.GENERIC_CREATE);
    const order: string[] = [];
    const result = await createSiteAccountOnPage(s.ctx, async () => {
      order.push(`save:${await s.raw.inputValue("#e")}`);
      return creds;
    }, { autoAcknowledge: true });
    expect(result).toBe("CREATED");
    expect(order).toEqual(["save:"]);
    expect(s.posts).toHaveLength(1);
    const sent = new URLSearchParams(s.posts[0]);
    expect(Object.fromEntries(sent)).toEqual({ email: creds.email, password: creds.password, confirm: creds.password, website: "", terms: "on" });
    await s.close();
  });

  it("leaves the terms box and the button to the user without the permission", async () => {
    const s = await open(pages.GENERIC_CREATE);
    expect(await createSiteAccountOnPage(s.ctx, async () => creds, {})).toBe("TERMS");
    expect(s.posts).toEqual([]);
    expect(await s.raw.isChecked("#terms")).toBe(false);
    await s.close();
  });

  it("asks for a password no longer than the box takes, and switches from the sign-in form to create", async () => {
    const s = await open(pages.ICIMS_CREATE, pages.CHECK_EMAIL, "https://careers-acme.icims.com/jobs/12/register");
    const save = vi.fn(async () => ({ email: creds.email, password: "Abcdef23456!xyzQ" }));
    expect(await createSiteAccountOnPage(s.ctx, save, {})).toBe("CREATED");
    expect(save).toHaveBeenCalledWith(16);
    await s.close();

    const two = await open(pages.GENERIC_SIGN_IN);
    await two.raw.context().route("**/register", (route) => route.fulfill({ contentType: "text/html", body: route.request().method() === "POST" ? pages.CHECK_EMAIL : pages.GENERIC_CREATE }));
    expect(await createSiteAccountOnPage(two.ctx, async () => creds, { autoAcknowledge: true })).toBe("CREATED");
    await two.close();
  });

  it.each([
    ["a name field beside them", pages.GENERIC_CREATE.replace('<label for="p">', '<label for="n">Full name</label><input id="n"><label for="p">')],
    ["two email boxes", pages.GENERIC_CREATE.replace('<label for="p">', '<label for="e2">Confirm email</label><input id="e2" type="email"><label for="p">')],
    ["another origin", pages.GENERIC_CREATE.replace('action="/register"', 'action="https://evil.example.com/x"')],
    ["a GET form", pages.GENERIC_CREATE.replace('method="post"', 'method="get"')],
    ["two create buttons", pages.GENERIC_CREATE.replace("</form>", "<button>Register</button></form>")],
    ["another wording", pages.GENERIC_CREATE.replace(">Create Account<", ">Join now<")],
    ["a username, not an email", pages.GENERIC_CREATE.replace('<label for="e">Email</label><input id="e" name="email" type="email">', '<label for="e">Username</label><input id="e" name="user">')],
    ["a human check in words", pages.GENERIC_CREATE.replace("<h1>", "<p>Prove you are human before you continue.</p><h1>")],
    ["a tiny password box", pages.GENERIC_CREATE.replaceAll('type="password"', 'type="password" maxlength="8"')],
  ])("types nothing with %s", async (_name, html) => {
    const s = await open(html);
    const save = vi.fn(async () => creds);
    expect(await createSiteAccountOnPage(s.ctx, save, { autoAcknowledge: true })).toBe("UNAVAILABLE");
    expect(save).not.toHaveBeenCalled();
    expect(await s.raw.inputValue("#p")).toBe("");
    expect(s.posts).toEqual([]);
    await s.close();
  });

  it("a CAPTCHA leaves the button to the user", async () => {
    const s = await open(pages.GENERIC_CREATE.replace("</form>", '<div class="g-recaptcha" style="width:100px;height:40px"></div></form>'));
    expect(await createSiteAccountOnPage(s.ctx, async () => creds, { autoAcknowledge: true })).toBe("CAPTCHA");
    expect(s.posts).toEqual([]);
    await s.close();
  });

  it.each([
    ["This account already exists", "EXISTS"],
    ["Password is too simple", "REJECTED"],
  ])("reports %s", async (words, want) => {
    const s = await open(pages.GENERIC_CREATE, pages.GENERIC_CREATE.replace("<h1>", `<div role="alert">${words}</div><h1>`));
    expect(await createSiteAccountOnPage(s.ctx, async () => creds, { autoAcknowledge: true })).toBe(want);
    await s.close();
  });

  it("signs in, and reads a refusal", async () => {
    const ok = await open(pages.ICIMS_SIGN_IN, pages.APPLICATION, "https://careers-acme.icims.com/jobs/12/login");
    expect(await signInToSite(ok.ctx, creds)).toBe("OK");
    expect(Object.fromEntries(new URLSearchParams(ok.posts[0]))).toEqual({ email: creds.email, password: creds.password });
    await ok.close();
    const bad = await open(pages.GENERIC_SIGN_IN, pages.GENERIC_SIGN_IN.replace("<h1>", '<div role="alert">Wrong password</div><h1>'));
    expect(await signInToSite(bad.ctx, creds)).toBe("FAILED");
    await bad.close();
  });

  it("types only the email on the identify step and presses Next; the terms box needs the permission", async () => {
    const url = "https://eeho.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1/job/1/apply/email";
    const no = await open(pages.ORACLE_IDENTIFY, pages.ORACLE_CODE, url);
    expect(await identifyOnSite(no.ctx, creds.email, {})).toBe("TERMS");
    expect(no.posts).toEqual([]);
    await no.close();
    const yes = await open(pages.ORACLE_IDENTIFY, pages.ORACLE_CODE, url);
    expect(await identifyOnSite(yes.ctx, creds.email, { autoAcknowledge: true })).toBe("OK");
    expect(Object.fromEntries(new URLSearchParams(yes.posts[0]))).toEqual({ "primary-email": creds.email, terms: "on" });
    await yes.close();
  });
});
