import { describe, expect, it } from "vitest";
import { createJinaFetcher } from "./job-posting-fetcher";

type Call = { url: string; init: RequestInit };

function fakeFetch(respond: () => Response): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("createJinaFetcher", () => {
  it("fetches markdown with a token budget, refuses redirects and sends no key by default", async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response("# Job"));
    const text = await createJinaFetcher({ fetchImpl }).fetchText("https://r.jina.ai/https://example.com/jobs/1");
    expect(text).toBe("# Job");
    const init = calls[0]?.init ?? {};
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toMatchObject({ "X-Return-Format": "markdown", "X-Token-Budget": "15000" });
    expect(JSON.stringify(init.headers)).not.toContain("Authorization");
  });

  it("sends the API key as a bearer token when configured", async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response("ok"));
    await createJinaFetcher({ fetchImpl, apiKey: "jina_abc" }).fetchText("https://r.jina.ai/https://example.com/1");
    expect(calls[0]?.init.headers).toMatchObject({ Authorization: "Bearer jina_abc" });
  });

  it("refuses to call any host other than the reader", async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response("x"));
    await expect(createJinaFetcher({ fetchImpl }).fetchText("https://evil.test/https://example.com")).rejects.toThrow();
    await expect(createJinaFetcher({ fetchImpl }).fetchText("http://169.254.169.254/latest")).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it("throws on non-OK responses", async () => {
    const { fetchImpl } = fakeFetch(() => new Response("nope", { status: 429 }));
    await expect(createJinaFetcher({ fetchImpl }).fetchText("https://r.jina.ai/https://example.com/1")).rejects.toThrow(/429/);
  });

  it("stops reading after the byte cap", async () => {
    const big = "a".repeat(5_000_000);
    const { fetchImpl } = fakeFetch(() => new Response(big));
    const text = await createJinaFetcher({ fetchImpl, maxBytes: 100_000 }).fetchText("https://r.jina.ai/https://example.com/1");
    expect(text.length).toBe(100_000);
  });
});
