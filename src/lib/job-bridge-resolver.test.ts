import { describe, expect, it } from "vitest";
import type { FetcherDeps } from "./ats-fetchers";
import { findCurrentBoard, MAX_BOARD_PROBES, resolveBridge, type KnownCompany } from "./job-bridge-resolver";

const none: KnownCompany = { sources: [], postings: [] };
const query = { company: "Acme Inc", title: "Software Engineer", location: "" };
const job = (id: number, title: string) => ({ id, title, absolute_url: `https://boards.greenhouse.io/acme/jobs/${id}` });

function deps(handler: (url: string) => Response | Promise<Response>) {
  const calls: string[] = [];
  const d: FetcherDeps = {
    now: () => new Date("2026-12-23T00:00:00Z"),
    fetch: async (url, init) => {
      calls.push(url);
      expect(init?.redirect).toBe("error");
      return handler(url);
    },
  };
  return { d, calls };
}
const greenhouse = (jobs: unknown[]) => (url: string) =>
  url.startsWith("https://boards-api.greenhouse.io/v1/boards/acme/") ? Response.json({ jobs }) : new Response("", { status: 404 });

describe("resolveBridge", () => {
  it("finds one match on a probed board", async () => {
    const { d, calls } = deps(greenhouse([job(1, "Software Engineer"), job(2, "Recruiter")]));
    const r = await resolveBridge(query, none, d);
    expect(r).toMatchObject({ kind: "found", matches: [{ title: "Software Engineer", ats: "GREENHOUSE" }] });
    for (const url of calls) expect(new URL(url).hostname).toMatch(/^(boards-api\.greenhouse\.io|api(\.eu)?\.lever\.co|api\.ashbyhq\.com)$/);
  });

  it("returns several for the user to pick", async () => {
    const { d } = deps(greenhouse([job(1, "Software Engineer, Ads"), job(2, "Software Engineer, Maps")]));
    const r = await resolveBridge(query, none, d);
    expect(r.kind === "found" && r.matches).toHaveLength(2);
  });

  it("offers to watch a board without the job", async () => {
    const { d } = deps(greenhouse([job(1, "Recruiter")]));
    expect(await resolveBridge(query, none, d)).toEqual({ kind: "none", watch: { ats: "GREENHOUSE", token: "acme" } });
  });

  it("reports none within the probe budget when no board exists", async () => {
    const { d, calls } = deps(() => new Response("", { status: 404 }));
    expect(await resolveBridge({ ...query, company: "Blue Sky Technologies" }, none, d)).toEqual({ kind: "none", watch: null });
    // Lever's existing EU fallback is a second host for the same probe.
    expect(calls.filter((u) => !u.includes("api.eu.lever.co")).length).toBeLessThanOrEqual(MAX_BOARD_PROBES);
  });

  it("says unreachable on network errors", async () => {
    const { d } = deps(() => {
      throw new Error("offline");
    });
    expect(await resolveBridge(query, none, d)).toEqual({ kind: "unreachable" });
  });

  it("uses stored postings without any request", async () => {
    const { d, calls } = deps(() => new Response("", { status: 500 }));
    const known: KnownCompany = { sources: [], postings: [{ title: "Software Engineer", location: "", url: "https://acme.example/1", ats: "LEVER" }] };
    expect((await resolveBridge(query, known, d)).kind).toBe("found");
    expect(calls).toEqual([]);
  });
});

describe("findCurrentBoard", () => {
  const dead = { ats: "GREENHOUSE" as const, token: "acme" };
  const ashbyJobs = { jobs: [{ id: "1", title: "Engineer", jobUrl: "https://jobs.ashbyhq.com/acme/1" }] };
  const ashby = (token: string) => (url: string) =>
    url.startsWith(`https://api.ashbyhq.com/posting-api/job-board/${token}?`) ? Response.json(ashbyJobs) : new Response("", { status: 404 });

  it("finds the company on another job board and never asks the dead one again", async () => {
    const { d, calls } = deps(ashby("acme"));
    expect(await findCurrentBoard("Acme", dead, d)).toEqual({ kind: "found", board: { ats: "ASHBY", token: "acme" } });
    expect(calls.some((u) => u.startsWith("https://boards-api.greenhouse.io/v1/boards/acme/"))).toBe(false);
    for (const url of calls) expect(new URL(url).hostname).toMatch(/^(boards-api\.greenhouse\.io|api(\.eu)?\.lever\.co|api\.ashbyhq\.com)$/);
  });

  it("takes a Greenhouse board only when the board's own name fits the company", async () => {
    const board = (name: string) => (url: string) => {
      if (url === "https://boards-api.greenhouse.io/v1/boards/acmehq") return Response.json({ name });
      if (url.startsWith("https://boards-api.greenhouse.io/v1/boards/acmehq/")) return Response.json({ jobs: [job(1, "Engineer")] });
      return new Response("", { status: 404 });
    };
    expect(await findCurrentBoard("Acme", dead, deps(board("Acme Inc")).d)).toEqual({ kind: "found", board: { ats: "GREENHOUSE", token: "acmehq" }, publishedName: "Acme Inc" });
    expect(await findCurrentBoard("Acme", dead, deps(board("Zenith")).d)).toEqual({ kind: "none" });
  });

  it("does not claim an empty board, and stays within the probe budget", async () => {
    const empty = deps((url) => (url.includes("ashbyhq") ? Response.json({ jobs: [] }) : new Response("", { status: 404 })));
    expect(await findCurrentBoard("Blue Sky Technologies", { ats: "LEVER", token: "bluesky" }, empty.d)).toEqual({ kind: "none" });
    expect(empty.calls.filter((u) => !u.includes("api.eu.lever.co")).length).toBeLessThanOrEqual(MAX_BOARD_PROBES);
  });

  it("says unreachable rather than not found when the boards could not be asked", async () => {
    const { d } = deps(() => new Response("", { status: 500 }));
    expect(await findCurrentBoard("Acme", dead, d)).toEqual({ kind: "unreachable" });
  });
});
