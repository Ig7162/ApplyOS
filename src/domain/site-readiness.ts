/**
 * "Only forms it can finish": a site's track record decides whether a new job is worth starting. Pure. It only holds
 * back a queued job; it never fails, hides or submits anything. Everything here is codes and counts.
 */
import { detectAts } from "./job-url";
import type { HumanReason } from "./application-transition";

/** Raise when a filler change could make a failing site work: older failures then stop counting. */
export const FILLER_GENERATION = 8;
/** A failure older than this says nothing about today's filler. */
export const EVIDENCE_MAX_AGE_MS = 14 * 24 * 60 * 60_000;
export const SITE_OUTCOME_RETENTION_DAYS = 90;
/** How often a held job looks again. */
export const HOLD_RECHECK_MS = 30 * 60_000;
const NEEDED = 2;

// ---------- which site ----------

/** Job systems used by many companies, by vendor domain. */
const VENDORS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["greenhouse", ["greenhouse.io"]], ["lever", ["lever.co"]], ["ashby", ["ashbyhq.com"]],
  ["workday", ["myworkdayjobs.com", "myworkdaysite.com"]], ["icims", ["icims.com"]], ["csod", ["csod.com"]],
  ["clearcompany", ["clearcompany.com"]], ["paycor", ["paycor.com", "recruitingbypaycor.com"]], ["paylocity", ["paylocity.com"]],
  ["ukg", ["ultipro.com", "ukg.net"]], ["smartrecruiters", ["smartrecruiters.com"]], ["jobvite", ["jobvite.com"]],
  ["workable", ["workable.com"]], ["bamboohr", ["bamboohr.com"]], ["jazzhr", ["applytojob.com"]], ["breezy", ["breezy.hr"]],
  ["taleo", ["taleo.net"]], ["successfactors", ["successfactors.com", "ns2cloud.com"]], ["oracle", ["oraclecloud.com"]], ["adp", ["adp.com"]],
  ["dayforce", ["dayforcehcm.com"]], ["rippling", ["rippling.com"]], ["recruitee", ["recruitee.com"]], ["teamtailor", ["teamtailor.com"]],
];
/** Vendors whose company is the first part of the path, not the host. */
const BY_PATH: ReadonlySet<string> = new Set(["greenhouse", "lever", "ashby", "smartrecruiters", "jobvite", "workable", "rippling"]);

export interface SiteKeys {
  /** The job system, else the site's host. */
  family: string;
  /** One company's board on it (the family itself for an ordinary site). */
  board: string;
  /** Many companies share this family. */
  shared: boolean;
}

export function siteKeys(url: string): SiteKeys {
  if (!URL.canParse(url)) return { family: "other", board: "other", shared: false };
  const u = new URL(url);
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  const vendor = detectAts(u) ?? VENDORS.find(([, domains]) => domains.some((d) => host === d || host.endsWith(`.${d}`)))?.[0];
  if (!vendor) return { family: host, board: host, shared: false };
  const first = u.pathname.split("/").find(Boolean);
  const slug = BY_PATH.has(vendor)
    ? (first === "embed" ? u.searchParams.get("for") : first)
    : (u.searchParams.get("clientId") ?? u.searchParams.get("cid"));
  const company = BY_PATH.has(vendor) ? vendor : host;
  return { family: vendor, board: slug ? `${company}/${slug.toLowerCase().slice(0, 100)}` : host, shared: true };
}

// ---------- how one attempt ended ----------

export const SITE_OUTCOMES = ["FINISHED", "USER_ONLY", "COULD_NOT", "BLOCKED"] as const;
export type SiteOutcome = (typeof SITE_OUTCOMES)[number];
export type OutcomeCode =
  | "SUBMITTED" | "PROVEN" | "FILLED" | "SIGN_IN" | "QUESTION" | "SITE_BLOCKED"
  | "NO_FORM" | "STUCK_FIRST_PAGE" | "FIELD_FAILED" | "NO_SUBMIT_BUTTON" | "NOTHING_FILLED" | "AUTOMATION_ERROR" | "RUN_TIMEOUT";

/** Counts and codes of one attempt. Never a label or a value. */
export interface AttemptFacts {
  submitted: boolean;
  /** How it ended, when it failed. */
  failureCode: string | null;
  /** The code of the error that stopped the filler while it was working, if one did. */
  broke: string | null;
  /** The error was a network blip or the like. */
  transient: boolean;
  /** The last handoff (or park). */
  reason: HumanReason | null;
  reasonCode: string | null;
  proven: boolean;
  /** No button to send the form was found. */
  noButton: boolean;
  filled: number;
  requiredFailed: number;
}

/** Endings that say nothing about the filler. */
const IGNORED: ReadonlySet<string> = new Set([
  "CANCELLED", "NETWORK_ERROR", "WORKER_LOST", "WORKER_SHUTDOWN", "RUNNER_LOST", "CONTAINER_START_FAILED", "POSTING_CLOSED", "SUBMIT_UNKNOWN",
]);

const said = (outcome: SiteOutcome, code: OutcomeCode) => ({ outcome, code });

/** Null = says nothing either way. */
export function classifyAttempt(f: AttemptFacts): { outcome: SiteOutcome; code: OutcomeCode } | null {
  if (f.submitted) return said("FINISHED", "SUBMITTED");
  if (f.transient || [f.failureCode, f.broke].some((c) => c !== null && IGNORED.has(c))) return null;
  if (f.reasonCode === "SITE_BLOCKED") return said("BLOCKED", "SITE_BLOCKED");
  if (f.reasonCode === "NO_FORM" || f.reasonCode === "STUCK_FIRST_PAGE") return said("COULD_NOT", f.reasonCode);
  if (f.broke === "AUTOMATION_ERROR" || f.broke === "RUN_TIMEOUT") return said("COULD_NOT", f.broke);
  if (f.proven) return said("FINISHED", "PROVEN");
  if (f.reason === "LOGIN_REQUIRED" || f.reason === "CAPTCHA" || f.reason === "WORKDAY_ACCOUNT" || f.reasonCode === "PRIVACY_NOTICE") {
    return said("USER_ONLY", "SIGN_IN");
  }
  // One or two fields that would not stick are questions the user can answer; many of them are the filler's failure.
  const manyFailed = f.requiredFailed >= 3 && f.requiredFailed * 4 > f.filled + f.requiredFailed;
  if (f.requiredFailed > 0 && (f.filled === 0 || manyFailed)) return said("COULD_NOT", "FIELD_FAILED");
  if (f.noButton) return said("COULD_NOT", "NO_SUBMIT_BUTTON");
  if (f.reason !== "UNKNOWN_FIELD" && f.reason !== "FINAL_REVIEW") return null;
  if (f.filled > 0) return said("FINISHED", "FILLED");
  return f.reason === "FINAL_REVIEW" ? said("COULD_NOT", "NOTHING_FILLED") : said("USER_ONLY", "QUESTION");
}

// ---------- the verdict ----------

export interface OutcomeRow {
  applicationId: string;
  family: string;
  board: string;
  outcome: SiteOutcome;
  generation: number;
  at: Date;
}

export type Readiness = "ready" | "unproven" | "not_ready";

export interface Verdict {
  verdict: Readiness;
  /** One plain sentence when not ready. */
  reason: string | null;
  /** It was held on evidence that no longer counts: one job at a time tries again. */
  retry: boolean;
  /** The board or family the verdict is about. */
  key: string;
  finished: number;
  total: number;
}

const fresh = (generation: number, at: Date, now: Date, current: number): boolean =>
  generation >= current && now.getTime() - at.getTime() <= EVIDENCE_MAX_AGE_MS;

export const BLOCKED_REASON = "This site blocks automated browsers.";
export const UNREADABLE_REASON = "ApplyOS couldn't read this form.";
export const RETRY_REASON = "ApplyOS is trying one other job on this site first.";

/**
 * Not ready = two or more applications failed since the last finished one, and at least one failure is from the current
 * filler and recent; two old ones are retried, and one new failure then holds the site again.
 */
function judge(rows: readonly OutcomeRow[], key: string, boardsNeeded: number, now: Date, generation: number): Verdict {
  const counting = rows.filter((r) => r.outcome !== "USER_ONLY").sort((a, b) => b.at.getTime() - a.at.getTime());
  const finished = counting.filter((r) => r.outcome === "FINISHED").length;
  const end = counting.findIndex((r) => r.outcome === "FINISHED");
  // The latest failure of each application: retries of one job are one piece of evidence.
  const streak = new Map<string, OutcomeRow>();
  for (const r of end < 0 ? counting : counting.slice(0, end)) if (!streak.has(r.applicationId)) streak.set(r.applicationId, r);
  const failed = [...streak.values()];
  const current = failed.filter((r) => fresh(r.generation, r.at, now, generation)).length;
  const enough = failed.length >= NEEDED && new Set(failed.map((r) => r.board)).size >= boardsNeeded;
  const held = enough && (current >= NEEDED || (current > 0 && failed.length - current >= NEEDED));
  const retry = enough && !held && current === 0;
  const blocked = failed.filter((r) => r.outcome === "BLOCKED").length >= NEEDED;
  return {
    verdict: held ? "not_ready" : end === 0 ? "ready" : "unproven",
    reason: held ? (blocked ? BLOCKED_REASON : `ApplyOS couldn't finish the last ${failed.length} applications on this site.`) : null,
    retry, key, finished, total: counting.length,
  };
}

/** The company's own board first, when it says something; else the whole job system (which needs two companies). */
export function siteVerdict(url: string, rows: readonly OutcomeRow[], now: Date, generation = FILLER_GENERATION): Verdict {
  const site = siteKeys(url);
  const board = judge(rows.filter((r) => r.board === site.board), site.board, 1, now, generation);
  if (!site.shared || board.verdict !== "unproven" || board.retry) return board;
  return judge(rows.filter((r) => r.family === site.family), site.family, 2, now, generation);
}

/** A read of this job's own form (domain/xray.ts). */
export interface FormRead {
  coverage: string | null;
  code: string | null;
  generation: number;
  at: Date;
}

/** Only what says the form cannot be worked: a sign-in, CAPTCHA, notice, limit or a failed visit says nothing. */
const UNWORKABLE: ReadonlySet<string> = new Set(["NO_FORM", "BLOCKED"]);

export function jobVerdict(url: string, rows: readonly OutcomeRow[], read: FormRead | null, now: Date, generation = FILLER_GENERATION): Verdict {
  const site = siteVerdict(url, rows, now, generation);
  if (site.verdict === "not_ready" || !read) return site;
  if (read.coverage !== "not_readable" || !UNWORKABLE.has(read.code ?? "") || !fresh(read.generation, read.at, now, generation)) return site;
  const { family } = siteKeys(url);
  if (rows.some((r) => r.family === family && r.outcome === "FINISHED")) return site;
  return { ...site, verdict: "not_ready", reason: read.code === "BLOCKED" ? BLOCKED_REASON : UNREADABLE_REASON, retry: false };
}

export interface SiteLine {
  family: string;
  finished: number;
  total: number;
  verdict: Readiness;
}

/** One line per family for the Sites list; a single bad board does not mark its family. */
export function siteList(rows: readonly OutcomeRow[], now: Date, generation = FILLER_GENERATION): SiteLine[] {
  return [...new Set(rows.map((r) => r.family))].sort().flatMap((family) => {
    const own = rows.filter((r) => r.family === family);
    const shared = own.some((r) => r.board !== family);
    const v = judge(own, family, shared ? 2 : 1, now, generation);
    return v.total === 0 ? [] : [{ family, finished: v.finished, total: v.total, verdict: v.verdict }];
  });
}
