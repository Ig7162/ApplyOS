import { describe, expect, it } from "vitest";
import { fetchJobSource, parseWorkdayPostedOn, WORKDAY_SEARCH_TERMS, type FetcherDeps } from "./ats-fetchers";

const now = new Date("2026-12-20T12:00:00Z");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function deps(handler: (url: string, init?: RequestInit) => Response | Promise<Response>, extra: Partial<FetcherDeps> = {}): { d: FetcherDeps; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  return {
    calls,
    d: { fetch: async (url, init) => { calls.push({ url, init }); return handler(url, init); }, now: () => now, ...extra },
  };
}

describe("greenhouse", () => {
  it("parses jobs, decodes escaped descriptions and reads years of experience", async () => {
    const { d, calls } = deps(() => json({ jobs: [
      { id: 1, title: "Software Engineer, New Grad", absolute_url: "https://boards.greenhouse.io/acme/jobs/1", updated_at: "2026-12-18T10:00:00-05:00", location: { name: "Raleigh, NC" }, content: "&lt;p&gt;Requires 3+ years of experience.&lt;/p&gt;" },
      { id: 2, title: "Backend Engineer", absolute_url: "https://boards.greenhouse.io/acme/jobs/2", location: { name: "Remote" }, content: "&lt;p&gt;New grads welcome&lt;/p&gt;" },
      { id: 3, title: "Broken" },
      { id: 4, title: "Local", absolute_url: "http://localhost/admin" },
    ] }));
    const r = await fetchJobSource("GREENHOUSE", "acme", d);
    expect(calls[0]?.url).toBe("https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true");
    expect(calls[0]?.init?.redirect).toBe("error");
    if (!r.ok) throw new Error("expected ok");
    expect(r.complete).toBe(true);
    expect(r.postings.map((p) => p.externalId)).toEqual(["1", "2"]);
    expect(r.postings[0]).toMatchObject({ title: "Software Engineer, New Grad", location: "Raleigh, NC", minYears: 3, remote: null });
    expect(r.postings[0]?.postedAt?.toISOString()).toBe("2026-12-18T15:00:00.000Z");
    expect(r.postings[1]).toMatchObject({ remote: true, minYears: null });
  });
});

describe("lever", () => {
  it("parses postings, joins locations and reads list text", async () => {
    const { d } = deps(() => json([
      { id: "a-1", text: "Junior Developer", hostedUrl: "https://jobs.lever.co/acme/a-1", createdAt: 1766000000000, country: "US", workplaceType: "hybrid", categories: { location: "Raleigh, NC", allLocations: ["Raleigh, NC", "Remote"] }, descriptionPlain: "Join us", lists: [{ content: "<li>2+ years of experience with Go</li>" }] },
    ]));
    const r = await fetchJobSource("LEVER", "acme", d);
    if (!r.ok) throw new Error("expected ok");
    expect(r.postings[0]).toMatchObject({ externalId: "a-1", location: "Raleigh, NC; Remote", country: "US", remote: false, minYears: 2 });
  });
  it("falls back to the EU host on 404", async () => {
    const { d, calls } = deps((url) => (url.startsWith("https://api.lever.co") ? json({}, 404) : json([])));
    const r = await fetchJobSource("LEVER", "acme", d);
    expect(r.ok).toBe(true);
    expect(calls.map((c) => new URL(c.url).hostname)).toEqual(["api.lever.co", "api.eu.lever.co"]);
  });
});

describe("ashby", () => {
  it("parses jobs and skips unlisted ones", async () => {
    const { d } = deps(() => json({ jobs: [
      { id: "x1", title: "Software Engineer", location: "Remote - US", isRemote: true, jobUrl: "https://jobs.ashbyhq.com/acme/x1", publishedAt: "2026-12-01T00:00:00.000+00:00", descriptionPlain: "Looking for 1-3 years of experience", address: { postalAddress: { addressCountry: "United States" } } },
      { id: "x2", title: "Hidden", location: "Raleigh, NC", jobUrl: "https://jobs.ashbyhq.com/acme/x2", isListed: false },
    ] }));
    const r = await fetchJobSource("ASHBY", "acme", d);
    if (!r.ok) throw new Error("expected ok");
    expect(r.postings).toHaveLength(1);
    expect(r.postings[0]).toMatchObject({ externalId: "x1", remote: true, country: "United States", minYears: 1 });
  });
});

describe("workday", () => {
  it("searches, pages, dedupes, builds public links and is not a complete list", async () => {
    const page = (n: number, prefix: string) => ({ jobPostings: Array.from({ length: n }, (_, i) => ({ title: `Software Engineer ${prefix}${i}`, externalPath: `/job/Raleigh-NC/${prefix}${i}_R${i}`, locationsText: "Raleigh, NC", postedOn: "Posted 3 Days Ago" })) });
    const { d, calls } = deps((_url, init) => {
      const b = JSON.parse(String(init?.body)) as { offset: number; searchText: string };
      if (b.searchText === WORKDAY_SEARCH_TERMS[0]) return json(b.offset === 0 ? page(20, "a") : page(2, "b"));
      return json({ jobPostings: [] });
    });
    const r = await fetchJobSource("WORKDAY", "acme/wd5/Careers", d);
    if (!r.ok) throw new Error("expected ok");
    expect(r.complete).toBe(false);
    expect(r.postings).toHaveLength(22);
    expect(calls[0]?.url).toBe("https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/Careers/jobs");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(r.postings[0]?.url).toBe("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Raleigh-NC/a0_R0");
    expect(r.postings[0]?.minYears).toBeNull();
    expect(r.postings[0]?.postedAt?.toISOString()).toBe("2026-12-17T12:00:00.000Z");
  });
  it("refuses a bad slug without any request", async () => {
    const { d, calls } = deps(() => json({}));
    expect(await fetchJobSource("WORKDAY", "../evil", d)).toEqual({ ok: false, code: "BAD_SLUG" });
    expect(calls).toHaveLength(0);
  });
  it("parses posted-on text", () => {
    expect(parseWorkdayPostedOn("Posted Today", now)?.toISOString()).toBe(now.toISOString());
    expect(parseWorkdayPostedOn("Posted Yesterday", now)?.toISOString()).toBe("2026-12-19T12:00:00.000Z");
    expect(parseWorkdayPostedOn("Posted 30+ Days Ago", now)?.toISOString()).toBe("2026-11-20T12:00:00.000Z");
    expect(parseWorkdayPostedOn("whatever", now)).toBeNull();
  });
});

describe("failures", () => {
  it("maps HTTP and network problems to short codes", async () => {
    expect(await fetchJobSource("GREENHOUSE", "x", deps(() => json({}, 404)).d)).toEqual({ ok: false, code: "NOT_FOUND" });
    expect(await fetchJobSource("GREENHOUSE", "x", deps(() => json({}, 429)).d)).toEqual({ ok: false, code: "RATE_LIMITED" });
    expect(await fetchJobSource("GREENHOUSE", "x", deps(() => json({}, 500)).d)).toEqual({ ok: false, code: "HTTP_ERROR" });
    expect(await fetchJobSource("GREENHOUSE", "x", deps(() => { throw new Error("boom"); }).d)).toEqual({ ok: false, code: "NETWORK" });
    expect(await fetchJobSource("GREENHOUSE", "x", deps(() => new Response("not json", { status: 200 })).d)).toEqual({ ok: false, code: "BAD_RESPONSE" });
    expect(await fetchJobSource("GREENHOUSE", "x", deps(() => json({ nope: true })).d)).toEqual({ ok: false, code: "BAD_RESPONSE" });
  });
  it("stops reading a response that is too big", async () => {
    const big = "x".repeat(2000);
    const { d } = deps(() => new Response(JSON.stringify({ jobs: [], pad: big })), { maxBytes: 500 });
    expect(await fetchJobSource("GREENHOUSE", "x", d)).toEqual({ ok: false, code: "TOO_LARGE" });
  });
});
