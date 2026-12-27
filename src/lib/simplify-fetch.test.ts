import { describe, expect, it, vi } from "vitest";
import { fetchSimplifyList, SIMPLIFY_LIST_URL } from "./simplify-fetch";

const now = new Date("2026-12-23T12:00:00Z");

describe("fetchSimplifyList", () => {
  it("sends the ETag to the fixed https host without following redirects, and reports 304", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(null, { status: 304 }));
    expect(await fetchSimplifyList({ fetch, now, etag: '"a"' })).toEqual({ kind: "not_modified" });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(SIMPLIFY_LIST_URL);
    expect(new URL(SIMPLIFY_LIST_URL).protocol).toBe("https:");
    expect(init?.redirect).toBe("error");
    expect(init?.headers).toMatchObject({ "if-none-match": '"a"' });
    expect(init?.headers).not.toHaveProperty("authorization");
  });

  it("sends the optional token", async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response("x", { headers: { etag: '"b"' } }));
    expect(await fetchSimplifyList({ fetch, now, token: "t" })).toEqual({ kind: "ok", text: "x", etag: '"b"' });
    expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: "Bearer t" });
  });

  it("reports rate limits, oversize bodies and network failures", async () => {
    const limited = async () => new Response("", { status: 403, headers: { "retry-after": "120" } });
    expect(await fetchSimplifyList({ fetch: limited, now })).toEqual({ kind: "error", code: "RATE_LIMITED", status: 403, retryAfterMs: 120_000 });
    const huge = async () => new Response("x", { headers: { "content-length": String(20 * 1024 * 1024) } });
    expect(await fetchSimplifyList({ fetch: huge, now })).toMatchObject({ kind: "error", code: "TOO_LARGE" });
    const down = async () => { throw new TypeError("fetch failed"); };
    expect(await fetchSimplifyList({ fetch: down, now })).toMatchObject({ kind: "error", code: "NETWORK" });
  });
});
