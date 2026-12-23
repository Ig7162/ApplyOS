/**
 * The few GitHub REST calls of self-improvement. The host is fixed, redirects are refused, every call is time limited,
 * and errors carry a status only: never the token, a request body or a response body.
 */
import { z } from "zod";

export const GITHUB_API = "https://api.github.com";
export const DEFAULT_GITHUB_REPO = "Ig7162/ApplyOS";
export const DIGEST_LABELS = ["applyos-digest", "claude-fix"] as const;
export const FIX_BASE_BRANCH = "claude/updates";
const TIMEOUT_MS = 15_000;

export class GithubError extends Error {
  override readonly name = "GithubError";
  /** 0 = no answer (network, timeout or a refused redirect). */
  constructor(readonly status: number) {
    super(`GitHub request failed (${status})`);
  }
}

/** `owner/name`, or null for anything that could change the request path. */
export function parseRepo(value: string | undefined): string | null {
  const repo = value?.trim() || DEFAULT_GITHUB_REPO;
  return /^[A-Za-z0-9-]{1,39}\/(?!\.\.?$)[A-Za-z0-9_.-]{1,100}$/.test(repo) ? repo : null;
}

export const fixPullsUrl = (repo: string) =>
  `https://github.com/${repo}/pulls?q=${encodeURIComponent(`is:pr is:open base:${FIX_BASE_BRANCH}`)}`;

const issueSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  labels: z.array(z.object({ name: z.string() })).default([]),
  pull_request: z.unknown().optional(),
});
const pullSchema = z.object({ title: z.string(), head: z.object({ ref: z.string() }) });

export interface UpsertResult {
  number: number;
  created: boolean;
  /** False when GitHub dropped a label, so the fix workflow will not start. */
  labelled: boolean;
}

export function createGithubClient(options: { token: string; repo: string; fetch?: typeof fetch }) {
  const repo = parseRepo(options.repo);
  if (!repo) throw new Error("GITHUB_REPO must look like owner/name");
  const send = options.fetch ?? fetch;

  async function call(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await send(`${GITHUB_API}/repos/${repo}${path}`, {
        method,
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${options.token}`,
          "User-Agent": "applyos",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new GithubError(0);
    }
    if (!res.ok) throw new GithubError(res.status);
    return res.json().catch(() => {
      throw new GithubError(res.status);
    });
  }

  /** One issue per title: a second digest of the same day replaces the body. */
  async function upsertIssue(title: string, body: string): Promise<UpsertResult> {
    const listed = z.array(issueSchema).parse(await call("GET", `/issues?labels=${DIGEST_LABELS[0]}&state=all&per_page=30`));
    const existing = listed.find((i) => i.title === title && i.pull_request === undefined);
    const issue = existing
      ? issueSchema.parse(await call("PATCH", `/issues/${existing.number}`, { body }))
      : issueSchema.parse(await call("POST", "/issues", { title, body, labels: [...DIGEST_LABELS] }));
    const names = new Set(issue.labels.map((l) => l.name));
    return { number: issue.number, created: !existing, labelled: DIGEST_LABELS.every((l) => names.has(l)) };
  }

  /** Open nightly-fix pull requests. Needs "Pull requests: read" on a private repo; throws without it. */
  async function countOpenFixPulls(): Promise<number> {
    const pulls = z.array(pullSchema).parse(await call("GET", `/pulls?state=open&base=${encodeURIComponent(FIX_BASE_BRANCH)}&per_page=50`));
    return pulls.filter((p) => p.title.startsWith("Nightly fix:")).length;
  }

  return { upsertIssue, countOpenFixPulls };
}
export type GithubClient = ReturnType<typeof createGithubClient>;
