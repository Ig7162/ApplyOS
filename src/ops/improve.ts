/** The nightly self-improvement job: build the digest once a day and put it in one GitHub issue. I/O comes in through deps. */
import type { Logger } from "pino";
import { z } from "zod";
import { GithubError, type GithubClient } from "@/lib/github";
import type { Digest } from "@/lib/improvement-digest";
import { EMPTY_IMPROVE_STATE, type ImproveState } from "@/lib/improvement-status";

export const DIGEST_MINUTE = 30;
export const MAX_ATTEMPTS = 3;
export const RETRY_AFTER_MS = 30 * 60_000;
export const DIGEST_WINDOW_MS = 24 * 60 * 60_000;
const DEFAULT_HOUR = 3;

/** Compose passes unset variables as "". A bad hour falls back rather than stopping the healing service. */
const improveEnvSchema = z.object({
  IMPROVE_DIGEST_ENABLED: z.string().default("").transform((v) => v === "true"),
  IMPROVE_DIGEST_HOUR: z.preprocess((v) => (v === "" ? undefined : v), z.coerce.number().int().min(0).max(23).default(DEFAULT_HOUR)).catch(DEFAULT_HOUR),
  GITHUB_ISSUES_TOKEN: z.string().default(""),
  GITHUB_REPO: z.string().default(""),
});

export function parseImproveEnv(source: Record<string, string | undefined>) {
  const e = improveEnvSchema.parse(source);
  return { enabled: e.IMPROVE_DIGEST_ENABLED, hour: e.IMPROVE_DIGEST_HOUR, token: e.GITHUB_ISSUES_TOKEN, repo: e.GITHUB_REPO };
}

/** Server local date, YYYY-MM-DD. */
export function localDay(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** Due from HH:30 local until the day is done, so a server that was asleep catches up. */
export function isDue(now: Date, hour: number, state: ImproveState): boolean {
  const day = localDay(now);
  if (state.doneDay === day) return false;
  if (now.getHours() * 60 + now.getMinutes() < hour * 60 + DIGEST_MINUTE) return false;
  if (state.attemptDay !== day) return true;
  return state.attempts < MAX_ATTEMPTS && now.getTime() - (state.attemptedAt ?? 0) >= RETRY_AFTER_MS;
}

export interface ImproveDeps {
  enabled: boolean;
  hour: number;
  now(): Date;
  loadState(): Promise<ImproveState | null>;
  saveState(state: ImproveState): Promise<void>;
  build(since: Date, now: Date): Promise<Digest>;
  /** Null when no usable token or repo is configured. */
  github: GithubClient | null;
  record(event: { check: string; action: string; result: string }): Promise<void>;
  log: Logger;
}

export const issueTitle = (day: string) => `ApplyOS digest ${day}`;
/** The digest has no backticks (they are stripped), so it cannot leave the fence. */
export const issueBody = (digest: Digest) => `Automatic nightly digest. No personal data is meant to be here.\n\n\`\`\`text\n${digest.text}\n\`\`\`\n`;

export function createImproveJob(d: ImproveDeps) {
  let running = false;

  async function event(action: string, result: string) {
    d.log.info({ check: "self-improvement", action, result }, "ops.action");
    await d.record({ check: "self-improvement", action, result }).catch(() => d.log.warn("ops.event_not_saved"));
  }

  async function run(): Promise<void> {
    const stored = (await d.loadState()) ?? EMPTY_IMPROVE_STATE;
    const state = { ...stored, enabled: d.enabled };
    const now = d.now();
    if (!d.enabled || !isDue(now, d.hour, state)) {
      // So /system can say "off" or "on, not run yet".
      if (stored.enabled !== d.enabled || stored === EMPTY_IMPROVE_STATE) await d.saveState(state);
      return;
    }
    const day = localDay(now);
    const attempts = (state.attemptDay === day ? state.attempts : 0) + 1;
    const attempted = { ...state, attemptDay: day, attempts, attemptedAt: now.getTime() };
    // Saved first: a crash mid-run must not turn into a tight retry loop.
    await d.saveState(attempted);

    try {
      const digest = await d.build(new Date(now.getTime() - DIGEST_WINDOW_MS), now);
      if (digest.empty) {
        await d.saveState({ ...attempted, doneDay: day, lastResult: "nothing to report" });
        await event("digest", "nothing to report");
        return;
      }
      if (!d.github) {
        await d.saveState({ ...attempted, doneDay: day, lastResult: "no GITHUB_ISSUES_TOKEN or bad GITHUB_REPO" });
        await event("digest", "not sent: no GITHUB_ISSUES_TOKEN or bad GITHUB_REPO");
        return;
      }
      const issue = await d.github.upsertIssue(issueTitle(day), issueBody(digest));
      const result = `${issue.created ? "opened" : "updated"} issue #${issue.number} (${digest.issues} problems)${issue.labelled ? "" : "; labels missing, the fix will not start"}`;
      await d.saveState({ ...attempted, doneDay: day, lastDigestAt: now.getTime(), issueNumber: issue.number, lastResult: result });
      await event("digest", result);
    } catch (e) {
      // The name and status only: an error message could quote the request.
      const why = e instanceof GithubError ? `GitHub ${e.status}` : e instanceof Error ? e.name : "unknown";
      await d.saveState({ ...attempted, lastResult: `failed (${why}), attempt ${attempts} of ${MAX_ATTEMPTS}` });
      await event("digest", `failed (${why})`);
    }
  }

  /** Never overlaps itself and never throws. */
  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      await run();
    } catch (e) {
      d.log.warn({ errName: e instanceof Error ? e.name : "unknown" }, "ops.improve_failed");
    } finally {
      running = false;
    }
  }

  return { tick };
}
