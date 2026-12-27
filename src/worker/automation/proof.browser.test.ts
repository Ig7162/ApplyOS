import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { isProven } from "@/domain/proof";
import { createAshbyFiller } from "./ashby-filler";
import { createGenericFiller } from "./generic-filler";
import { createGreenhouseFiller } from "./greenhouse-filler";
import { createLeverFiller } from "./lever-filler";
import type { FillerContext, FormFiller, PageLike, StepResult } from "./types";

/** "Proof before Ready": each filler believes it filled the form and the page says otherwise. Real Chrome, no network. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [], education: [],
});
const fast = { settlePauseMs: 0, parsePauseMs: 0, pollMs: 50, formWaitMs: 1500, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 400, fieldTimeoutMs: 2500, stuckGraceMs: 300 };
const doc = (body: string) => `<!doctype html><meta charset="utf-8"><title>Apply</title>${body}`;

interface Site {
  url: string;
  filler: () => FormFiller;
  event: string;
  /** The box the page later loses or changes. */
  first: string;
  label: RegExp;
  html: string;
  /** A required box of the same markup, appended to the form. */
  extra: string;
  form: string;
}

const star = ' <span class="required">✱</span>';
const lq = (label: string, control: string) => `<li class="application-question"><div class="application-label">${label}${star}</div><div class="application-field">${control}</div></li>`;
const gh = (id: string, label: string, type = "text") => `<div class="field"><label for="${id}">${label}*</label><input id="${id}" type="${type}" aria-required="true" required></div>`;
const ab = (id: string, label: string, type = "text") => `<div class="_fieldEntry_1"><label class="_required_1 ashby-application-form-question-title" for="${id}">${label}</label><input id="${id}" name="${id}" type="${type}" required></div>`;

const SITES: Record<string, Site> = {
  greenhouse: {
    url: "https://job-boards.greenhouse.io/acme/jobs/1",
    filler: () => createGreenhouseFiller(fast),
    event: "greenhouse.summary",
    first: "#first_name",
    label: /First Name/,
    form: "form#application-form",
    html: `<form id="application-form">${gh("first_name", "First Name")}${gh("last_name", "Last Name")}${gh("email", "Email", "email")}<button type="submit">Submit application</button></form>`,
    extra: gh("extra", "Badge colour"),
  },
  ashby: {
    url: "https://jobs.ashbyhq.com/acme/11111111-1111-4111-8111-111111111111/application",
    filler: () => createAshbyFiller(fast),
    event: "ashby.summary",
    first: "#_systemfield_name",
    label: /Name/,
    form: "form",
    html: `<form>${ab("_systemfield_name", "Name")}${ab("_systemfield_email", "Email", "email")}<button type="submit">Submit Application</button></form>`,
    extra: ab("extra", "Badge colour"),
  },
  lever: {
    url: "https://jobs.lever.co/acme/1/apply",
    filler: () => createLeverFiller(fast),
    event: "lever.summary",
    first: '[name="name"]',
    label: /Full name/,
    form: "form ul",
    html: `<form id="application-form" onsubmit="return false"><ul>${lq("Full name", '<input type="text" name="name" required>')}${lq("Email", '<input type="email" name="email" required>')}</ul><button type="submit">Submit application</button></form>`,
    extra: lq("Badge colour", '<input type="text" name="extra" required>'),
  },
  agent: {
    url: "https://careers.example.test/apply",
    filler: () => createGenericFiller(fast),
    event: "generic.summary",
    first: "#fn",
    label: /First Name/,
    form: "form",
    html: '<main><form onsubmit="return false"><label for="fn">First Name*</label><input id="fn" required><label for="em">Email*</label><input id="em" type="email" required><button type="submit">Submit application</button></form></main>',
    extra: '<label for="x">Badge colour*</label><input id="x" required>',
  },
};

type Handoff = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

describe.skipIf(!executablePath)("proof before Ready, on a real DOM", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** Runs to the final review. `then` runs in the page once the filler has finished filling. */
  async function run(url: string, html: string, filler: FormFiller, event: string, then?: (arg: unknown) => void, arg?: unknown) {
    const page: Page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: doc(html) }));
    const events: Array<Record<string, unknown>> = [];
    let done = false;
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl: url,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}), resume: null },
      report: () => {},
      log: (name, data) => {
        events.push({ event: name, ...data });
        // Sent on the same connection, so it lands before anything the filler reads next.
        if (name === event && then && !done) {
          done = true;
          void page.evaluate(then, arg);
        }
      },
    };
    const handoffs: Handoff[] = [];
    for await (const result of filler.run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoffs.push(result);
      if (result.reason === "FINAL_REVIEW" || handoffs.length > 3) break;
    }
    const last = handoffs.at(-1)!;
    return { page, handoffs, last, proof: last.proof?.result, log: events.map((e) => JSON.stringify(e)).join("\n") };
  }
  const go = (s: Site, then?: (arg: unknown) => void, arg?: unknown) => run(s.url, s.html, s.filler(), s.event, then, arg);

  describe.each(Object.entries(SITES))("%s", (_name, site) => {
    it("proves a form that holds everything", { timeout: 90_000 }, async () => {
      const { page, last, proof, log } = await go(site);
      expect(last.reason, log).toBe("FINAL_REVIEW");
      expect(proof && isProven(proof), JSON.stringify(proof) + log).toBe(true);
      expect(proof!.required).toBeGreaterThanOrEqual(2);
      await page.close();
    });

    it("writes a lost answer once more", { timeout: 90_000 }, async () => {
      const { page, handoffs, proof, log } = await go(site, (selector) => {
        (document.querySelector(selector as string) as HTMLInputElement).value = "";
      }, site.first);
      expect(handoffs.map((h) => h.reason), log).toEqual(["FINAL_REVIEW"]);
      expect(proof && isProven(proof), JSON.stringify(proof) + log).toBe(true);
      expect(await page.inputValue(site.first)).not.toBe("");
      await page.close();
    });

    it.each([["lost", "", "EMPTY"], ["changed", "Mallory", "CHANGED"]])("asks, and never proves, when the page keeps an answer %s", { timeout: 90_000 }, async (_, kept, reason) => {
      const { page, handoffs, proof, log } = await go(site, (arg) => {
        const [selector, value] = arg as [string, string];
        const box = document.querySelector(selector) as HTMLInputElement;
        box.value = value;
        box.addEventListener("input", () => (box.value = value));
      }, [site.first, kept]);
      expect(handoffs[0]?.reason, log).toBe("UNKNOWN_FIELD");
      expect(handoffs[0]?.detail, log).toMatch(site.label);
      expect(proof && isProven(proof), log).toBe(false);
      expect(proof?.unproven.map((u) => u.reason), log).toContain(reason);
      await page.close();
    });

    it("counts a required question that appears late", { timeout: 90_000 }, async () => {
      const { page, handoffs, proof, log } = await go(site, (arg) => {
        const [form, extra] = arg as [string, string];
        setTimeout(() => document.querySelector(form)!.insertAdjacentHTML("beforeend", extra), 300);
      }, [site.form, site.extra]);
      expect(handoffs[0]?.reason, log).toBe("UNKNOWN_FIELD");
      expect(handoffs[0]?.detail, log).toContain("Badge colour");
      expect(proof && isProven(proof), log).toBe(false);
      await page.close();
    });
  });

  it.each([
    ["a greyed Next", '<button type="button" disabled>Next</button>', "NEXT"],
    ["a pop-up", '<div role="dialog" aria-modal="true" style="position:fixed;inset:0;background:#0008"><div style="background:#fff;margin:40px;padding:20px"><h2>Before you go</h2><p>Please read this.</p><button type="button">Start over</button></div></div>', "DIALOG"],
  ])("does not prove a form under %s", { timeout: 90_000 }, async (_, added, problem) => {
    const site = SITES.greenhouse!;
    const { page, proof, log } = await go(site, (html) => document.body.insertAdjacentHTML("beforeend", html as string), added);
    expect(proof && isProven(proof), log).toBe(false);
    expect(proof?.problems, log).toContain(problem);
    await page.close();
  });

  it("counts the pages the agent left as well as the last", { timeout: 90_000 }, async () => {
    const paged = `<main><form onsubmit="return false"><div id="one"><label for="fn">First Name*</label><input id="fn" required><label for="ln">Last Name*</label><input id="ln" required><button type="button" id="next">Next</button></div></form></main><script>
document.getElementById('next').onclick = () => { document.getElementById('one').outerHTML = '<div><label for="em">Email*</label><input id="em" type="email" required><button type="submit">Submit application</button></div>'; };
</script>`;
    const { page, last, proof, log } = await run("https://careers.example.test/apply", paged, createGenericFiller(fast), "none");
    expect(last.reason, log).toBe("FINAL_REVIEW");
    expect(proof?.pages.map((p) => p.required), JSON.stringify(proof) + log).toEqual([2, 1]);
    expect(proof && isProven(proof), log).toBe(true);
    await page.close();
  });
});
