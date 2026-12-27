import { describe, expect, it } from "vitest";
import { parseRetryAfter, pollBoard } from "./feed-fetch";

const now = new Date("2026-12-22T12:00:00Z");
const none = { etag: null, lastModified: null };
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });

describe("pollBoard", () => {
  it("reads Greenhouse's first_published and updated_at", async () => {
    const r = await pollBoard("GREENHOUSE", "acme", none, {
      now: () => now,
      fetch: async () => json({ jobs: [{ id: 1, title: "Software Engineer", absolute_url: "https://boards.greenhouse.io/acme/jobs/1", first_published: "2026-12-20T00:00:00Z", updated_at: "2026-12-22T00:00:00Z" }] }, { headers: { etag: '"v1"' } }),
    });
    expect(r).toMatchObject({ kind: "ok", etag: '"v1"', requests: 1 });
    if (r.kind !== "ok") throw new Error("ok expected");
    expect(r.postings[0]?.postedAt?.toISOString()).toBe("2026-12-20T00:00:00.000Z");
    expect(r.postings[0]?.atsUpdatedAt?.toISOString()).toBe("2026-12-22T00:00:00.000Z");
  });
  it("reads Lever createdAt and Ashby publishedAt", async () => {
    const lever = await pollBoard("LEVER", "acme", none, { now: () => now, fetch: async () => json([{ id: "a", text: "Engineer", hostedUrl: "https://jobs.lever.co/acme/a", createdAt: now.getTime() }]) });
    const ashby = await pollBoard("ASHBY", "acme", none, { now: () => now, fetch: async () => json({ jobs: [{ id: "b", title: "Engineer", jobUrl: "https://jobs.ashbyhq.com/acme/b", publishedAt: now.toISOString() }] }) });
    for (const r of [lever, ashby]) expect(r.kind === "ok" && r.postings[0]?.postedAt?.getTime()).toBe(now.getTime());
  });
  it("sends validators and reports 304 as unchanged", async () => {
    let sent: Headers | null = null;
    const r = await pollBoard("ASHBY", "acme", { etag: '"v1"', lastModified: "Mon, 21 Dec 2026 00:00:00 GMT" }, {
      now: () => now,
      fetch: async (_url, init) => {
        sent = new Headers(init?.headers);
        return new Response(null, { status: 304 });
      },
    });
    expect(r).toEqual({ kind: "not_modified", requests: 1 });
    expect(sent).toEqual(new Headers({ accept: "application/json", "user-agent": "ApplyOS-job-discovery", "if-none-match": '"v1"', "if-modified-since": "Mon, 21 Dec 2026 00:00:00 GMT" }));
  });
  it("reports status and Retry-After on 429 and 5xx, and rejects bad JSON shapes", async () => {
    const limited = await pollBoard("LEVER", "acme", none, { now: () => now, fetch: async () => new Response("", { status: 429, headers: { "retry-after": "120" } }) });
    expect(limited).toMatchObject({ kind: "error", code: "RATE_LIMITED", status: 429, retryAfterMs: 120_000 });
    const down = await pollBoard("GREENHOUSE", "acme", none, { now: () => now, fetch: async () => new Response("", { status: 503 }) });
    expect(down).toMatchObject({ kind: "error", code: "HTTP_ERROR", status: 503 });
    const odd = await pollBoard("ASHBY", "acme", none, { now: () => now, fetch: async () => json({ nope: true }) });
    expect(odd).toMatchObject({ kind: "error", code: "BAD_RESPONSE" });
    expect(parseRetryAfter("Tue, 22 Dec 2026 12:01:00 GMT", now)).toBe(60_000);
  });
});
