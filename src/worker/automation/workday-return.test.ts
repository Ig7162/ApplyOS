import { describe, expect, it } from "vitest";
import { isWorkdayHomePath, isWorkdayJobPath, workdayReturnUrl, WORKDAY_MESSAGES } from "@/domain/workday-account";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { resumeDataSchema } from "@/db/types";
import { createGenericFiller } from "./generic-filler";
import { classifyClick, type ClickContext } from "./generic/clicks";
import { createFakeSite, type FakeField, type FakeSite } from "./generic/fake-page";
import type { PageControl } from "./generic/scan";
import type { FillerContext, StepResult, WorkdayVault } from "./types";

const HOST = "acme.wd12.myworkdayjobs.com";
const JOB = `https://${HOST}/en-US/External/job/Remote/Engineer_R1`;
const HOME = `https://${HOST}/en-US/External/userHome`;
const fields: FakeField[] = [
  { id: "g1", kind: "text", label: "First name", required: true },
  { id: "g2", kind: "email", label: "Email", required: true },
];
const answers = buildCandidateAnswers(
  resumeDataSchema.parse({
    schemaVersion: 1,
    basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
    work: [], education: [], skills: [], certifications: [], projects: [],
  }),
  { workAuthorization: "US citizen", requiresSponsorship: false },
);
const vault: WorkdayVault = { find: async () => null, credentials: async () => null, create: async () => null, setStatus: async () => {} };
const fast = { sleep: async () => undefined, pollMs: 5, formWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0, fieldTimeoutMs: 200, optionWaitMs: 10, lateFrameWaitMs: 5 };

async function run(sites: Record<string, FakeSite>, redirects: Record<string, string>, jobUrl = JOB) {
  const site = createFakeSite(sites, { redirects });
  const ctx: FillerContext = {
    page: site.page,
    jobUrl,
    signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null },
    workday: vault,
  };
  const handoffs: Array<Extract<StepResult, { kind: "NEEDS_HUMAN" }>> = [];
  for await (const step of createGenericFiller(fast).run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    handoffs.push(step);
    break;
  }
  const gotos = site.actions.filter((a) => a.type === "goto").map((a) => a.target);
  return { site, handoffs, gotos };
}

describe("returning to the job after a Workday sign-in", () => {
  it("knows Candidate Home and job pages, and only returns to the same tenant over https", () => {
    expect(isWorkdayHomePath(HOME)).toBe(true);
    expect(isWorkdayHomePath(JOB)).toBe(false);
    expect(isWorkdayJobPath(`${JOB}/apply/applyManually`)).toBe(true);
    expect(workdayReturnUrl(HOST, [JOB])).toBe(JOB);
    for (const bad of ["https://other.wd12.myworkdayjobs.com/en-US/x/job/1", `http://${HOST}/en-US/x/job/1`, "https://evil.example.com/job/1", HOME]) {
      expect(workdayReturnUrl(HOST, [bad])).toBeNull();
    }
  });

  it("goes from Candidate Home back to the job", async () => {
    // The first visit lands on Candidate Home; the second shows the application.
    const redirects: Record<string, string> = { [JOB]: HOME };
    const sites: Record<string, FakeSite> = {
      [HOME]: { buttons: [{ aid: "c1", text: "Apply", to: "https://elsewhere.example.test/" }] },
      [JOB]: { fields },
    };
    const site = createFakeSite(sites, { redirects });
    const goto = site.page.goto;
    site.page.goto = async (u) => {
      await goto(u);
      delete redirects[JOB];
    };
    const reasons: string[] = [];
    for await (const step of createGenericFiller(fast).run({
      page: site.page, jobUrl: JOB, signal: new AbortController().signal, workday: vault,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null },
    })) {
      if (step.kind !== "NEEDS_HUMAN") continue;
      reasons.push(step.reason);
      break;
    }
    expect(reasons).toEqual(["FINAL_REVIEW"]);
    expect(site.clicks()).toEqual([]);
    expect(site.values.get("g1")).toBe("Zelda");
  });

  it("tries twice, then hands off with a plain message and clicks nothing on Candidate Home", async () => {
    const { gotos, handoffs, site } = await run({ [HOME]: { buttons: [{ aid: "c1", text: "Apply" }] } }, { [JOB]: HOME });
    expect(gotos).toEqual([JOB, JOB, JOB]);
    expect(handoffs.map((h) => h.detail)).toEqual([WORKDAY_MESSAGES.returnFailed]);
    expect(site.clicks()).toEqual([]);
  });

  it("returns from another signed-in page, and leaves a signed-out one alone", async () => {
    const other = `https://${HOST}/en-US/External`;
    expect((await run({ [other]: { signedIn: true } }, { [JOB]: other })).gotos).toHaveLength(3);
    expect((await run({ [other]: {} }, { [JOB]: other })).gotos).toEqual([JOB]);
  });

  it("never returns to another host", async () => {
    const { gotos } = await run({ [HOME]: {} }, {}, "https://careers.example.test/job/1");
    expect(gotos).toEqual(["https://careers.example.test/job/1"]);
  });
});

describe("continuing an application", () => {
  const control: PageControl = { aid: "c", selector: "s", role: "button", text: "Continue Application", type: "button", href: null, region: "main", section: "", inForm: false, disabled: false };
  const base: ClickContext = { hasForm: false, entries: { education: 0, experience: 0 }, added: { education: 0, experience: 0 }, workday: true, workdayAccount: true };

  it("is clickable only on a Workday tenant with a vault account", () => {
    expect(classifyClick(control, base)).toBe("resume_application");
    expect(classifyClick({ ...control, text: "Resume my application" }, base)).toBe("resume_application");
    for (const ctx of [{ ...base, workday: false }, { ...base, workdayAccount: false }, { ...base, hasForm: true }]) expect(classifyClick(control, ctx)).toBeNull();
    for (const text of ["Resume", "Continue Application and Submit", "View Application"]) expect(classifyClick({ ...control, text }, base)).toBeNull();
  });
});
