/** What the ops service says about self-improvement, and what /system shows. No digest content and no token travel here. */
import { z } from "zod";
import { createGithubClient, fixPullsUrl, parseRepo } from "./github";
import { parseStored } from "./ops-protocol";

export const IMPROVE_STATE_KEY = "applyos:improve:state";

export const improveStateSchema = z.object({
  enabled: z.boolean(),
  /** Local date (YYYY-MM-DD) that needs nothing more. */
  doneDay: z.string().nullable(),
  attemptDay: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  attemptedAt: z.number().nullable(),
  /** When an issue was last written. */
  lastDigestAt: z.number().nullable(),
  issueNumber: z.number().int().positive().nullable(),
  lastResult: z.string(),
});
export type ImproveState = z.infer<typeof improveStateSchema>;

export const EMPTY_IMPROVE_STATE: ImproveState = {
  enabled: false,
  doneDay: null,
  attemptDay: null,
  attempts: 0,
  attemptedAt: null,
  lastDigestAt: null,
  issueNumber: null,
  lastResult: "not run yet",
};

export interface ImproveView {
  /** Null = the ops service has not reported. */
  state: ImproveState | null;
  pullsUrl: string | null;
  issueUrl: string | null;
  /** Null when there is no token or it may not read pull requests. */
  openPulls: number | null;
}

export async function loadImproveView(
  redis: { get(key: string): Promise<string | null> },
  env: { GITHUB_ISSUES_TOKEN?: string | undefined; GITHUB_REPO?: string | undefined },
  fetcher?: typeof fetch,
): Promise<ImproveView> {
  const state = parseStored(improveStateSchema, await redis.get(IMPROVE_STATE_KEY));
  const repo = parseRepo(env.GITHUB_REPO);
  let openPulls: number | null = null;
  if (repo && env.GITHUB_ISSUES_TOKEN) {
    const client = createGithubClient({ token: env.GITHUB_ISSUES_TOKEN, repo, ...(fetcher ? { fetch: fetcher } : {}) });
    openPulls = await client.countOpenFixPulls().catch(() => null);
  }
  return {
    state,
    pullsUrl: repo ? fixPullsUrl(repo) : null,
    issueUrl: repo && state?.issueNumber ? `https://github.com/${repo}/issues/${state.issueNumber}` : null,
    openPulls,
  };
}
