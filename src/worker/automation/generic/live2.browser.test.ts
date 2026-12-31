import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resumeDataSchema, setupFactsSchema } from "@/db/types";
import { employerKey } from "@/domain/employer-details";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createGenericFiller } from "../generic-filler";
import { denyPermissionPrompts } from "../permissions";
import { createGreenhouseFiller, installNameShim } from "../greenhouse-filler";
import type { FillerContext, PageLike, StepResult } from "../types";
import { CODE_MESSAGE } from "@/domain/verification-mail";
import { GenericActor } from "./actions";
import { installDom } from "./dom";
import { refineScan } from "./refine";
import { pageScanSchema, scanPage, type GenericField } from "./scan";
import { mapWorkdayField } from "../workday/rules";
import { DEAD_END, deadEnd, GRADUATION, ORACLE, oracle, PINPOINT_APPLY, pinpoint, UKG, ukg, WIDGETS_URL, widgets, AUTOFILL_URL, autofill, BOXES, boxes, PIN_URL, pinModal, DATE_URL, calendarOnly, EMPLOYER_URL, employerEntry } from "./live2-fixtures";

/** Forms from the second round of real runs, on a real Chrome DOM, no network. Skipped without Chrome. */
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "+1 910-555-0188", location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" }, links: [] },
  work: [{ company: "Ohanafy", title: "Software Engineer Intern", startDate: "2026-06", endDate: null, highlights: ["Built an importer"] }],
  education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science", startDate: "2022-08", endDate: "2026-12" }],
});
const settings = {
  authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false, residenceState: null, referralSource: "LinkedIn", pronouns: null,
  previouslyEmployedAtEmployer: false, inOfficeOk: null, is18OrOlder: true, preferredCodingLanguage: null, languages: ["English"], offerDeadline: null, locationPreferences: [],
  openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null,
  referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: true, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
};
const fast = { settlePauseMs: 0, parsePauseMs: 50, pollMs: 50, formWaitMs: 800, lateFrameWaitMs: 100, settleLoadMs: 500, settleIdleMs: 300, optionWaitMs: 800, fieldTimeoutMs: 4000 };

describe.skipIf(!executablePath)("second round of real forms", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  const serve = async (url: string, body: string | ((url: string) => string)): Promise<Page> => {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: typeof body === "string" ? body : body(r.request().url()) }));
    await page.goto(url);
    return page;
  };
  const scanOf = async (page: Page) => {
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    return refineScan(pageScanSchema.parse(await page.evaluate(scanPage, { tag: true, max: 250, maxControls: 120 })));
  };
  async function run(page: Page, jobUrl: string, handoffs = 1, saved = resume, setup?: Parameters<typeof buildCandidateAnswers>[3]) {
    const events: Array<Record<string, unknown>> = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike,
      jobUrl,
      signal: new AbortController().signal,
      profile: {
        fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(saved, {}, settings, setup),
        resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") },
      },
      log: (event, data) => void events.push({ event, ...data }),
    };
    const asked: Array<Extract<StepResult, { kind: "NEEDS_HUMAN" }>> = [];
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      asked.push(result);
      if (asked.length >= handoffs || result.reason === "FINAL_REVIEW") break;
    }
    const log = events.map((e) => JSON.stringify(e)).join("\n");
    return { asked, events, log };
  }

  const COMPANY = "https://www.mongo.example.test/careers/job/?gh_jid=8383896";
  const EMBED = "https://job-boards.greenhouse.io/embed/job_app?for=mongo&token=8383896";
  // The site drops gh_jid from the address, and only puts its Greenhouse frame in much later.
  const companyPage = (frame: boolean) => `<main><h1>Engineer</h1><div id="grnhse_app" style="margin-top:3000px"></div></main><script>
    history.replaceState(null, "", "/careers/jobs/8383896");
    ${frame ? `setTimeout(() => { document.querySelector("#grnhse_app").innerHTML = '<iframe id="grnhse_iframe" src="https://job-boards.greenhouse.io/embed/job_app?for=mongo&token=8383896"></iframe>'; }, 700);` : ""}
  </script>`;

  it.each([
    ["a frame that arrives late", true, undefined],
    ["the board already known for the posting", false, { board: "mongo", eu: false }],
  ])("finds a company page's Greenhouse form from %s", async (_name, frame, boardHint) => {
    const page = await serve(COMPANY, (url) => (url.includes("greenhouse.io") ? "<main>bare</main>" : companyPage(frame)));
    const visited: string[] = [];
    page.on("framenavigated", (f) => f === page.mainFrame() && visited.push(f.url()));
    const ctx: FillerContext = {
      page, jobUrl: COMPANY, signal: new AbortController().signal, ...(boardHint ? { boardHint } : {}),
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, settings), resume: null },
    };
    const filler = createGreenhouseFiller({ ...fast, embedWaitMs: 5000, formWaitMs: 100 });
    await expect(filler.run(ctx).next()).rejects.toThrow();
    expect(visited).toContain(EMBED);
  }, 60_000);

  it("reads and picks Pinpoint's react-selects, and names the three date lists", async () => {
    const page = await serve(PINPOINT_APPLY, pinpoint);
    const scan = await scanOf(page);
    expect(scan.fields.map((f) => `${f.kind}:${f.label}:${f.filled}`)).toEqual([
      "text:First name *:false",
      "text:Last name *:false",
      "email:Email *:false",
      "combobox:Country:true",
      "combobox:How did you hear about this job?:false",
      `select:${GRADUATION} (Day):false`,
      `select:${GRADUATION} (Month):false`,
      `select:${GRADUATION} (Year):false`,
    ]);
    // The inputs sit under what they show, as on the real page: the control box takes the click.
    const { log } = await run(page, PINPOINT_APPLY);
    expect(log).not.toContain("DEGRADED");
    expect(log).not.toContain("AI_ERROR");
    // The domain rules answer the parts they know; a day is never made up.
    expect(await page.locator(".date-select select").evaluateAll((els) => els.map((e) => (e as HTMLSelectElement).value))).toEqual(["", "December", "2026"]);
    expect(await page.locator(".react-select__single-value").allTextContents()).toEqual(["United States", "LinkedIn"]);
  }, 120_000);
  it.each(["nothing", "form"] as const)("gets past UKG's resume choice when the site does %s with the file", async (onFile) => {
    const page = await serve(UKG, ukg(onFile));
    const { asked, log } = await run(page, UKG);
    if (onFile === "form") expect(log).toContain("RESUME_UPLOADED");
    expect(await page.locator('input[name="first"]').inputValue()).toBe("Zelda");
    expect(asked.map((a) => a.reason)).toEqual(["FINAL_REVIEW"]);
  }, 120_000);

  it("presses Oracle's Next, then hands the emailed code to the user", async () => {
    const page = await serve(ORACLE, oracle);
    const { asked } = await run(page, ORACLE);
    expect(await page.locator("h1").textContent()).toBe("Confirm your identity");
    expect(asked[0]).toMatchObject({ reason: "LOGIN_REQUIRED", detail: "The site emailed you a code. Connect your verification inbox or open it." });
    expect(await page.locator('input[name="code"]').inputValue()).toBe("");
  }, 120_000);

  const codePage = (label: string, said: string) => `<main id="m"><h1>Confirm your identity</h1><p>${said}</p>
<label>${label} <input name="c"></label><button type="button" id="verify">Verify</button></main>
<script>document.querySelector('#verify').addEventListener('click', () => { document.querySelector('#m').innerHTML = '<h1>Thanks</h1><form><label>Favourite colour <input name="colour" required></label></form>'; });</script>`;
  const signInThenCode = `<main id="m"><h1>Sign in</h1><p>Sign in to continue your application.</p><label>Email address <input type="email" name="username" autocomplete="username"></label>
<label><input type="checkbox"> Remember me</label><button type="button" id="next">Next</button></main>
<script>document.querySelector('#next').addEventListener('click', () => { document.querySelector('#m').innerHTML = '<h1>Check your email</h1><p>We sent a code to your email.</p><label>Verification code <input name="c"></label><button type="button">Verify</button>'; });</script>`;
  const mailContext = (page: PageLike, url: string): FillerContext => ({
    page, jobUrl: url, signal: new AbortController().signal, mailbox: true,
    profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, settings), resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") } },
    log: () => {},
  });

  /** A run with the verification inbox on: each code ask is answered with the next of `codes`. */
  async function runWithCode(url: string, body: string, codes: string[]) {
    const page = await serve(url, body);
    const events: Array<Record<string, unknown>> = [];
    const notes: string[] = [];
    const ctx: FillerContext = {
      page: page satisfies PageLike, jobUrl: url, signal: new AbortController().signal, mailbox: true, note: (n) => void notes.push(n),
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, settings), resume: { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") } },
      log: (event, data) => void events.push({ event, ...data }),
    };
    const asked: Array<Extract<StepResult, { kind: "NEEDS_HUMAN" }>> = [];
    for await (const result of createGenericFiller(fast).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      asked.push(result);
      const code = result.mail ? codes.shift() : undefined;
      if (!code) break;
      result.mail!.give({ kind: "CODE", value: code });
    }
    return { page, asked, notes, log: JSON.stringify(events) };
  }

  it("types an emailed code into Oracle's one box and presses Verify", async () => {
    const { page, asked, log } = await runWithCode(ORACLE, oracle, ["482913"]);
    expect(await page.locator("h1").textContent()).toBe("Verified");
    expect(asked[0]?.mail).toMatchObject({ want: "CODE" });
    expect(log).toContain('"mail.use"');
    expect(log).not.toContain("482913");
  }, 120_000);

  it("spreads a code over single-character boxes", async () => {
    const { page, notes } = await runWithCode(BOXES, boxes, ["482913"]);
    expect(await page.locator("h1").textContent()).toBe("Thanks");
    expect(notes).toContain("Confirmed your email automatically");
  }, 120_000);

  it("leaves a rejected code to the user, with the boxes emptied", async () => {
    const { page, asked } = await runWithCode(BOXES, boxes, ["000000", "482913"]);
    expect(asked.at(-1)).toMatchObject({ reason: "LOGIN_REQUIRED", detail: expect.stringContaining("didn't take the emailed code") });
    expect(asked.at(-1)?.mail).toBeUndefined();
    expect(await page.locator('input[name="d1"]').inputValue()).toBe("");
  }, 120_000);

  it("reads Oracle's code pop-up as a code page that the inbox can fill", async () => {
    const { page, asked } = await runWithCode(PIN_URL, pinModal, ["482913"]);
    expect(asked[0]).toMatchObject({ reason: "LOGIN_REQUIRED", mail: { want: "CODE" } });
    expect(await page.locator("h1").textContent()).toBe("Thanks");
  }, 120_000);

  it.each([
    ["a box labelled Passcode", "Passcode", "We emailed you a code."],
    ["a box labelled Code", "Code", "We sent a code to your email."],
    ["a box labelled Email code", "Email code", "We sent a code to your email."],
    ["only an address to say it was emailed", "Verification code", "We sent a code to z***@example.test"],
  ])("looks in the inbox for %s", async (_name, label, said) => {
    const { page, asked } = await runWithCode(ORACLE, codePage(label, said), ["482913"]);
    expect(asked[0]).toMatchObject({ reason: "LOGIN_REQUIRED", mail: { want: "CODE" } });
    expect(await page.locator("h1").textContent()).toBe("Thanks");
  }, 120_000);

  it("moves a sign-in wait on to the inbox once the emailed code page shows", async () => {
    const page = await serve(ORACLE, signInThenCode);
    const ctx = mailContext(page, ORACLE);
    const steps = createGenericFiller(fast).run(ctx);
    const next = async () => {
      for (let r = await steps.next(); !r.done; r = await steps.next()) if (r.value.kind === "NEEDS_HUMAN") return r.value;
      throw new Error("no handoff");
    };
    const signIn = await next();
    expect(signIn.mail).toBeUndefined();
    expect(await signIn.isResolved(page)).toBe(false);
    // The user types the account name and presses Next themselves.
    await page.locator("#next").click();
    expect(await signIn.isResolved(page)).toBe(true);
    expect((await next()).mail).toMatchObject({ want: "CODE" });
    await steps.return(undefined);
  }, 120_000);

  it.each([
    ["texted", "We texted a code to your phone.", "not_emailed_phone"],
    ["a check for a person", "We emailed a code. To prove you own this address, enter it.", "not_emailed_human_check"],
  ])("says why it never looks when the code is %s", async (_name, said, why) => {
    const { asked, log } = await runWithCode(ORACLE, codePage("Verification code", said), []);
    expect(asked[0]?.mail).toBeUndefined();
    expect(asked[0]?.detail).not.toBe(CODE_MESSAGE);
    expect(log).toContain(why);
  }, 120_000);

  it("says a code was emailed when no inbox is connected", async () => {
    const page = await serve(PIN_URL, pinModal);
    const { asked, events } = await run(page, PIN_URL);
    expect(events).toContainEqual({ event: "mail.skip", why: "no_inbox" });
    expect(asked[0]).toMatchObject({ reason: "LOGIN_REQUIRED", detail: "The site emailed you a code. Connect your verification inbox or open it." });
    expect(asked[0]?.mail).toBeUndefined();
  }, 120_000);

  it("never says ready with nothing filled", async () => {
    const page = await serve(DEAD_END, deadEnd);
    const { asked } = await run(page, DEAD_END);
    expect(asked.map((a) => a.reason)).toEqual(["UNKNOWN_FIELD"]);
    expect(asked[0]?.code).toBe("STUCK_FIRST_PAGE");
  }, 120_000);

  it("answers permission prompts no before a page can ask", async () => {
    const chrome = await chromium.launch({ executablePath, args: ["--no-sandbox", "--remote-debugging-port=9417"] });
    const cdp = await chromium.connectOverCDP("http://127.0.0.1:9417");
    try {
      await denyPermissionPrompts(cdp);
      const context = cdp.contexts()[0]!;
      const page = await context.newPage();
      await page.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: "<p>x</p>" }));
      await page.goto("https://permissions.example.test/");
      const state = () => Promise.all(["geolocation", "notifications", "camera", "microphone"].map((name) => navigator.permissions.query({ name: name as PermissionName }).then((p) => p.state)));
      expect(await page.evaluate(state)).toEqual(["denied", "denied", "denied", "denied"]);
    } finally {
      await cdp.close();
      await chrome.close();
    }
  }, 60_000);

  it("is not blocked by a list left open, or by a radio drawn a moment late", async () => {
    const page = await serve(WIDGETS_URL, widgets);
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    const actor = new GenericActor(page, { fieldTimeoutMs: 4000, optionWaitMs: 800, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
    await expect(actor.pickFromMenu("#first", () => null)).rejects.toMatchObject({ code: "NO_OPTION" });
    await actor.pickFromMenu("#second", (texts) => texts.indexOf("Bachelor's Degree"));
    expect(await page.locator("#second .rw-input").textContent()).toBe("Bachelor's Degree");
    await actor.checkRadio("#radio");
    expect(await page.locator("#radio").isChecked()).toBe(true);
  }, 60_000);

  it("unticks the resume autofill box and adds the saved jobs itself", async () => {
    const two = resumeDataSchema.parse({
      ...resume,
      work: [...resume.work, { company: "Harbor Books", title: "Clerk", startDate: "2024-05", endDate: "2025-08", highlights: [] }],
    });
    const page = await serve(AUTOFILL_URL, autofill);
    const { log } = await run(page, AUTOFILL_URL, 1, two);
    expect(log).toContain("agent.autofill_off");
    expect(await page.locator('[type="checkbox"]').isChecked()).toBe(false);
    expect(await page.evaluate(() => (window as unknown as { parsed: number }).parsed)).toBe(0);
    expect(await page.locator("#work .entry").count()).toBe(2);
    expect(await page.locator("#edu .entry").count()).toBe(1);
    expect(await page.locator('#work input[name$=".company"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value))).toEqual(["Ohanafy", "Harbor Books"]);
  }, 120_000);

  it("falls back to a date box's calendar button when typing does not stay", async () => {
    const page = await serve(DATE_URL, calendarOnly);
    await page.evaluate(installNameShim);
    await page.evaluate(installDom);
    const actor = new GenericActor(page, { fieldTimeoutMs: 8000, optionWaitMs: 800, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
    await actor.fillDate('[id="info.dateAvailableToStart"]', "2027-01-04");
    expect(await page.locator("input").inputValue()).toBe("01/04/2027");
  }, 60_000);

  it.each([true, false])("fills a saved employer's address and reason for leaving, and never another's (saved: %s)", async (withSaved) => {
    const facts = setupFactsSchema.parse({
      employers: withSaved
        ? [{ key: employerKey(resume.work[0]!), addressLine1: "1 Example Way", city: "Raleigh", state: "NC", zip: "27601", reasonForLeaving: "Internship ended" }]
        : [],
    });
    const page = await serve(EMPLOYER_URL, employerEntry);
    const { asked } = await run(page, EMPLOYER_URL, 1, resume, { facts, private: { clearanceLevel: null }, grants: {} });
    const held = await page.locator(".work-history-group input").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    // Company, position, address, city, state, zip, reason.
    if (withSaved) {
      expect(held).toEqual(["Ohanafy", "Software Engineer Intern", "1 Example Way", "Raleigh", "North Carolina", "27601", "Internship ended"]);
      expect(asked.map((a) => a.reason)).toEqual(["FINAL_REVIEW"]);
    } else {
      // Nothing of the candidate's own home stands in for the employer's.
      expect(held).toEqual(["Ohanafy", "Software Engineer Intern", "", "", "", "", ""]);
      expect(asked[0]?.reason).toBe("UNKNOWN_FIELD");
      for (const label of ["Address", "City", "State", "Zip Code", "Reason for Leaving"]) expect(asked[0]?.detail).toContain(label);
    }
  }, 120_000);

  it("answers Paylocity's School Type from the degree, never with the school's name", () => {
    const field: GenericField = { aid: "a", selector: "#a", kind: "combobox", label: "School Type (Education 1)", required: true, filled: false, section: "", entry: { section: "education", index: 0 } };
    const answers = buildCandidateAnswers(resume, {}, settings);
    const result = mapWorkdayField(field, { answers, eeo: null, step: undefined, assigned: { experience: new Map(), education: new Map([[0, 0]]) } });
    expect(result).toMatchObject({ kind: "VALUE", value: "College" });
  });

});
