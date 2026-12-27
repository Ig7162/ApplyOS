import { describe, expect, it } from "vitest";
import {
  BLOCKED_REASON,
  classifyAttempt,
  EVIDENCE_MAX_AGE_MS,
  FILLER_GENERATION,
  jobVerdict,
  siteKeys,
  siteList,
  siteVerdict,
  UNREADABLE_REASON,
  type AttemptFacts,
  type OutcomeRow,
  type SiteOutcome,
} from "./site-readiness";

const NOW = new Date("2026-12-26T12:00:00Z");
const DAY = 24 * 60 * 60_000;
const URL_A = "https://careers.acme.com/jobs/1";
let n = 0;
/** A row for `url`, `age` days ago. */
const row = (outcome: SiteOutcome, age: number, url = URL_A, over: Partial<OutcomeRow> = {}): OutcomeRow => ({
  applicationId: `app${++n}`, ...pick(url), outcome, generation: FILLER_GENERATION, at: new Date(NOW.getTime() - age * DAY), ...over,
});
function pick(url: string) {
  const { family, board } = siteKeys(url);
  return { family, board };
}
const verdict = (rows: OutcomeRow[], url = URL_A) => siteVerdict(url, rows, NOW).verdict;

describe("siteKeys", () => {
  it("groups a job system by vendor and keeps one board per company", () => {
    expect(siteKeys("https://boards.greenhouse.io/acme/jobs/1")).toEqual({ family: "greenhouse", board: "greenhouse/acme", shared: true });
    expect(siteKeys("https://job-boards.greenhouse.io/embed/job_app?for=Acme&token=2").board).toBe("greenhouse/acme");
    expect(siteKeys("https://jobs.lever.co/beta/1").board).toBe("lever/beta");
    expect(siteKeys("https://acme.csod.com/x")).toEqual({ family: "csod", board: "acme.csod.com", shared: true });
    expect(siteKeys("https://www.recruitingbypaycor.com/career/Job.action?clientId=AB12").board).toBe("recruitingbypaycor.com/ab12");
    expect(siteKeys("https://www.recruitingbypaycor.com/x").family).toBe("paycor");
  });
  it("keeps a company's own Greenhouse page on its own host", () => {
    expect(siteKeys("https://acme.com/careers?gh_jid=1").board).toBe("acme.com");
    expect(siteKeys("https://www.beta.com/careers/job?gh_jid=2")).toEqual({ family: "beta.com", board: "beta.com", shared: false });
    expect(siteKeys("https://boards.greenhouse.io/embed/job_app?for=acme&token=1").board).toBe("greenhouse/acme");
    expect(siteKeys("https://boards.greenhouse.io/careers").board).toBe("greenhouse/careers");
  });
  it("uses the host for any other site", () => {
    expect(siteKeys(URL_A)).toEqual({ family: "careers.acme.com", board: "careers.acme.com", shared: false });
  });
});

describe("classifyAttempt", () => {
  const facts: AttemptFacts = {
    submitted: false, failureCode: "PREPARED", broke: null, transient: false, reason: "UNKNOWN_FIELD", reasonCode: null,
    proven: false, noButton: false, filled: 5, requiredFailed: 0,
  };
  const of = (over: Partial<AttemptFacts>) => classifyAttempt({ ...facts, ...over })?.outcome ?? null;

  it("finished: submitted, proven, or filled with only the user's questions left", () => {
    expect(of({ submitted: true, failureCode: null })).toBe("FINISHED");
    expect(of({ proven: true, reason: "FINAL_REVIEW" })).toBe("FINISHED");
    expect(of({})).toBe("FINISHED");
  });
  it("counts neither way when the user is needed", () => {
    for (const reason of ["LOGIN_REQUIRED", "CAPTCHA", "WORKDAY_ACCOUNT"] as const) expect(of({ reason, filled: 0 })).toBe("USER_ONLY");
    expect(of({ reasonCode: "PRIVACY_NOTICE", filled: 0 })).toBe("USER_ONLY");
    expect(of({ filled: 0 })).toBe("USER_ONLY");
  });
  it("could not", () => {
    expect(of({ reasonCode: "NO_FORM" })).toBe("COULD_NOT");
    expect(of({ reasonCode: "STUCK_FIRST_PAGE" })).toBe("COULD_NOT");
    expect(of({ requiredFailed: 3, filled: 5 })).toBe("COULD_NOT");
    expect(of({ noButton: true, reason: "FINAL_REVIEW" })).toBe("COULD_NOT");
    expect(of({ reason: "FINAL_REVIEW", filled: 0 })).toBe("COULD_NOT");
    expect(of({ broke: "AUTOMATION_ERROR", reason: null })).toBe("COULD_NOT");
    expect(of({ broke: "RUN_TIMEOUT" })).toBe("COULD_NOT");
  });
  it("a few fields that would not stick do not make it could-not", () => {
    expect(of({ requiredFailed: 2, filled: 1 })).toBe("FINISHED");
    expect(of({ requiredFailed: 3, filled: 9 })).toBe("FINISHED");
    expect(of({ requiredFailed: 1, filled: 0 })).toBe("COULD_NOT");
  });
  it("blocked", () => {
    expect(of({ reasonCode: "SITE_BLOCKED" })).toBe("BLOCKED");
  });
  it("ignores endings that are not about the site", () => {
    for (const failureCode of ["CANCELLED", "NETWORK_ERROR", "POSTING_CLOSED", "WORKER_LOST", "RUNNER_LOST", "WORKER_SHUTDOWN", "CONTAINER_START_FAILED"]) {
      expect(of({ failureCode, reasonCode: "NO_FORM" })).toBeNull();
    }
    expect(of({ broke: "AUTOMATION_ERROR", transient: true })).toBeNull();
    expect(of({ reason: null, failureCode: "HUMAN_TIMEOUT" })).toBeNull();
  });
});

describe("siteVerdict", () => {
  it("never holds an unknown site, or one with a single failure", () => {
    expect(verdict([])).toBe("unproven");
    expect(verdict([row("COULD_NOT", 1)])).toBe("unproven");
    expect(verdict([row("USER_ONLY", 1), row("USER_ONLY", 2), row("USER_ONLY", 3)])).toBe("unproven");
  });
  it("holds after two recent failures, with a plain reason and counts", () => {
    const v = siteVerdict(URL_A, [row("FINISHED", 5), row("COULD_NOT", 2), row("COULD_NOT", 1)], NOW);
    expect(v).toMatchObject({ verdict: "not_ready", reason: "ApplyOS couldn't finish the last 2 applications on this site.", finished: 1, total: 3 });
  });
  it("counts retries of one application once", () => {
    expect(verdict([row("COULD_NOT", 2, URL_A, { applicationId: "same" }), row("COULD_NOT", 1, URL_A, { applicationId: "same" })])).toBe("unproven");
  });
  it("is cleared by a newer finished one", () => {
    expect(verdict([row("COULD_NOT", 3), row("COULD_NOT", 2), row("FINISHED", 1)])).toBe("ready");
  });
  it("says when the site blocks browsers", () => {
    expect(siteVerdict(URL_A, [row("BLOCKED", 2), row("BLOCKED", 1)], NOW).reason).toBe(BLOCKED_REASON);
  });
  it("does not count old or earlier-generation failures, and retries such a site", () => {
    const old = [row("COULD_NOT", 20), row("COULD_NOT", 15)];
    expect(siteVerdict(URL_A, old, NOW)).toMatchObject({ verdict: "unproven", retry: true });
    const stale = [row("COULD_NOT", 1), row("COULD_NOT", 2)];
    expect(siteVerdict(URL_A, stale, NOW, FILLER_GENERATION + 1)).toMatchObject({ verdict: "unproven", retry: true });
    expect(siteVerdict(URL_A, stale, new Date(NOW.getTime() + EVIDENCE_MAX_AGE_MS)).verdict).toBe("unproven");
    expect(verdict([row("COULD_NOT", 20), row("COULD_NOT", 1)])).toBe("unproven");
  });
  it("holds again when the retry of a held site fails", () => {
    expect(verdict([row("COULD_NOT", 20), row("COULD_NOT", 15), row("COULD_NOT", 1)])).toBe("not_ready");
  });
});

describe("shared job systems", () => {
  const board = (slug: string) => `https://jobs.lever.co/${slug}/1`;
  it("one company's board does not condemn the rest", () => {
    const rows = [row("COULD_NOT", 2, board("bad")), row("COULD_NOT", 1, board("bad"))];
    expect(verdict(rows, board("bad"))).toBe("not_ready");
    expect(verdict(rows, board("other"))).toBe("unproven");
  });
  it("failures on two companies' boards say something about the system", () => {
    const rows = [row("COULD_NOT", 2, board("one")), row("COULD_NOT", 1, board("two"))];
    expect(verdict(rows, board("three"))).toBe("not_ready");
    // A board with its own success is judged by itself.
    expect(verdict([...rows, row("FINISHED", 3, board("good"))], board("good"))).toBe("ready");
  });
});

describe("jobVerdict (this job's form read)", () => {
  const read = { coverage: "not_readable", code: "NO_FORM", generation: FILLER_GENERATION, at: NOW };
  const job = (rows: OutcomeRow[], over: Partial<typeof read> = {}) => jobVerdict(URL_A, rows, { ...read, ...over }, NOW);

  it("holds a form that could not be read on a site never finished", () => {
    expect(job([])).toMatchObject({ verdict: "not_ready", reason: UNREADABLE_REASON });
    expect(job([], { code: "BLOCKED" }).reason).toBe(BLOCKED_REASON);
  });
  it("ignores walls, failed visits, partial reads, stale reads and finished sites", () => {
    for (const code of ["SIGN_IN", "CAPTCHA", "PRIVACY_NOTICE", "LIMIT", "TIMEOUT", "ERROR", "SITE_NOT_READ"]) expect(job([], { code }).verdict).toBe("unproven");
    expect(job([], { coverage: "first_page" }).verdict).toBe("unproven");
    expect(job([], { generation: FILLER_GENERATION - 1 }).verdict).toBe("unproven");
    expect(job([], { at: new Date(NOW.getTime() - 15 * DAY) }).verdict).toBe("unproven");
    expect(job([row("FINISHED", 60)]).verdict).not.toBe("not_ready");
  });
});

describe("siteList", () => {
  it("lists each family with finished of total", () => {
    const rows = [row("FINISHED", 1), row("COULD_NOT", 2), row("USER_ONLY", 2), row("USER_ONLY", 2, "https://x.test.com/a")];
    expect(siteList(rows, NOW)).toEqual([{ family: "careers.acme.com", finished: 1, total: 2, verdict: "ready" }]);
  });
});
