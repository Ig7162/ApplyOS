import { describe, expect, it, vi } from "vitest";
import { createGithubClient, GithubError, parseRepo } from "./github";
import { IMPROVE_STATE_KEY, loadImproveView } from "./improvement-status";

const TOKEN = "github_pat_TESTONLY";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const issue = (number: number, title: string, labels = ["applyos-digest", "claude-fix"]) => ({ number, title, labels: labels.map((name) => ({ name })) });

function client(...responses: Response[]) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => responses.shift() ?? json({}, 500));
  return { fetch, api: createGithubClient({ token: TOKEN, repo: "Ig7162/ApplyOS", fetch }) };
}

describe("github client", () => {
  it("opens one labelled issue against the fixed host, with no redirects and a timeout", async () => {
    const { api, fetch } = client(json([]), json(issue(7, "T"), 201));
    expect(await api.upsertIssue("T", "body")).toEqual({ number: 7, created: true, labelled: true });
    for (const [url, init] of fetch.mock.calls) {
      expect(String(url).startsWith("https://api.github.com/repos/Ig7162/ApplyOS/")).toBe(true);
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(String(url)).not.toContain(TOKEN);
    }
    expect(JSON.parse(String(fetch.mock.calls[1]?.[1]?.body))).toEqual({ title: "T", body: "body", labels: ["applyos-digest", "claude-fix"] });
  });

  it("updates the same day's issue and reports dropped labels", async () => {
    const { api, fetch } = client(json([issue(3, "T")]), json(issue(3, "T", [])));
    expect(await api.upsertIssue("T", "new")).toEqual({ number: 3, created: false, labelled: false });
    expect(fetch.mock.calls[1]?.[1]?.method).toBe("PATCH");
  });

  it("never puts the token or a response body in an error", async () => {
    const { api } = client(json({ message: `bad ${TOKEN}` }, 401));
    const error = await api.upsertIssue("T", "secret digest").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GithubError);
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/github_pat|secret digest/);
    const offline = createGithubClient({ token: TOKEN, repo: "a/b", fetch: async () => Promise.reject(new Error(TOKEN)) });
    await expect(offline.countOpenFixPulls()).rejects.toMatchObject({ status: 0, message: "GitHub request failed (0)" });
  });

  it("refuses repository names that could change the request path", () => {
    for (const bad of ["a/b/c", "../x", "a/..", "a/b?x=1", "https://evil.test/a"]) expect(parseRepo(bad)).toBeNull();
    expect(parseRepo("")).toBe("Ig7162/ApplyOS");
  });
});

describe("loadImproveView", () => {
  const redis = { get: async (key: string) => (key === IMPROVE_STATE_KEY ? null : "x") };
  it("works without a token, and counts only nightly-fix PRs with one", async () => {
    const none = vi.fn<typeof globalThis.fetch>();
    expect(await loadImproveView(redis, {}, none)).toMatchObject({ state: null, openPulls: null });
    expect(none).not.toHaveBeenCalled();
    const fetch = async () => json([{ title: "Nightly fix: 2026-12-23", head: { ref: "a" } }, { title: "Other", head: { ref: "b" } }]);
    expect((await loadImproveView(redis, { GITHUB_ISSUES_TOKEN: TOKEN }, fetch)).openPulls).toBe(1);
    expect((await loadImproveView(redis, { GITHUB_ISSUES_TOKEN: TOKEN }, async () => json({}, 403))).openPulls).toBeNull();
  });
});
