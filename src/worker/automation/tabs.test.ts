import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { ResumeData } from "@/db/types";
import { createGenericFiller } from "./generic-filler";
import { createTabs, tabDecision } from "./tabs";
import type { FillerContext, StepResult } from "./types";

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p && existsSync(p));
const JOB = "https://jobs.example.test/careers/engineer";
const resume: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", location: { country: "US" }, links: [] },
  work: [], education: [], skills: [], certifications: [], projects: [],
};
const form = '<form><label>First Name <input required></label><label>Last Name <input required></label><button type="submit">Submit application</button></form>';

describe("tabDecision", () => {
  const none = () => false;
  it("follows the same site and known job systems, and leaves sign-ins and other sites", () => {
    expect(tabDecision("https://jobs.example.test/apply", JOB, none)).toBe("follow");
    expect(tabDecision("https://boards.greenhouse.io/acme/jobs/1", JOB, none)).toBe("follow");
    expect(tabDecision("https://elsewhere.test/apply", JOB, none)).toBe("foreign");
    expect(tabDecision("https://www.linkedin.com/jobs/view/1", JOB, none)).toBe("foreign");
    expect(tabDecision("https://accounts.google.com/o/oauth2/auth", JOB, none)).toBe("sign_in");
    expect(tabDecision("https://jobs.example.test/oauth/authorize", JOB, none)).toBe("sign_in");
  });
});

describe.skipIf(!executablePath)("new tabs on a real browser", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, args: ["--no-sandbox", "--no-proxy-server", "--disable-background-networking"] });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function run(landing: string) {
    const context = await browser.newContext();
    await context.route("**/*", (route) => {
      const url = route.request().url();
      return route.fulfill({ contentType: "text/html", body: url === JOB ? `<main><h1>Engineer</h1>${landing}</main>` : url.startsWith("https://jobs.example.test/") ? `<main>${form}</main>` : "<main>Elsewhere</main>" });
    });
    const first = await context.newPage();
    const tabs = createTabs(first, (listener) => void context.on("page", listener));
    const notes: string[] = [];
    const ctx: FillerContext = {
      page: tabs.page, tabs, jobUrl: JOB, signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: buildCandidateAnswers(resume, {}, undefined), resume: null },
      note: (label) => void notes.push(label),
    };
    let handoff: Extract<StepResult, { kind: "NEEDS_HUMAN" }> | undefined;
    for await (const result of createGenericFiller({ settlePauseMs: 0, pollMs: 300, formWaitMs: 1500, lateFrameWaitMs: 100 }).run(ctx)) {
      if (result.kind !== "NEEDS_HUMAN") continue;
      handoff = result;
      break;
    }
    const url = tabs.page.url();
    const typed = await tabs.page.evaluate(() => (document.querySelector("input") as HTMLInputElement | null)?.value ?? null, undefined);
    await tabs.closeOthers();
    const open = context.pages().length;
    await context.close();
    return { handoff, url, typed, notes, open };
  }

  it.each([
    ["a button that calls window.open", `<button type="button" onclick="window.open('/apply')">Apply now</button>`],
    ["a window opened blank and sent on", `<button type="button" onclick="const w = window.open('about:blank'); setTimeout(() => w.location = '/apply', 100)">Apply now</button>`],
    ["a button in a target=_blank form", `<form action="/apply" target="_blank"><button type="button" onclick="this.form.submit()">Apply now</button></form>`],
  ])("follows %s and fills the form there", async (_name, landing) => {
    const { handoff, url, typed, notes, open } = await run(landing);
    expect(url).toContain("https://jobs.example.test/apply");
    expect(typed).toBe("Zelda");
    expect(handoff?.reason).toBe("FINAL_REVIEW");
    expect(notes).toContain("Opened the application in a new tab");
    expect(open).toBe(1);
  }, 60_000);

  it("leaves a tab on another site to the user", async () => {
    const { handoff, url, notes } = await run(`<button type="button" onclick="window.open('https://elsewhere.test/apply')">Apply now</button>`);
    expect(url).toBe(JOB);
    expect(handoff?.reason).toBe("UNKNOWN_FIELD");
    expect(notes).toEqual([]);
  }, 60_000);

  it("leaves a sign-in window to the user", async () => {
    const { handoff, url } = await run(`<button type="button" onclick="window.open('https://accounts.google.com/o/oauth2/auth')">Apply now</button>`);
    expect(url).toBe(JOB);
    expect(handoff?.reason).toBe("LOGIN_REQUIRED");
  }, 60_000);
});
