import { describe, expect, it, vi } from "vitest";
import { gotoWithRetry } from "./navigation";

const transient = () => new Error("page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://x");

describe("gotoWithRetry", () => {
  it("returns on first success without sleeping", async () => {
    const goto = vi.fn(async () => undefined);
    const sleep = vi.fn(async () => {});
    await gotoWithRetry({ goto }, "u", { sleep });
    expect(goto).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
  it("retries transient errors with the configured backoff and then succeeds", async () => {
    const goto = vi.fn().mockRejectedValueOnce(transient()).mockRejectedValueOnce(transient()).mockResolvedValue(undefined);
    const waits: number[] = [];
    await gotoWithRetry({ goto }, "u", { sleep: async (ms) => void waits.push(ms) });
    expect(goto).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([2000, 5000]);
  });
  it("throws the original error after the last attempt", async () => {
    const goto = vi.fn(async () => { throw transient(); });
    await expect(gotoWithRetry({ goto }, "u", { sleep: async () => {} })).rejects.toThrow(/ERR_TUNNEL_CONNECTION_FAILED/);
    expect(goto).toHaveBeenCalledTimes(3);
  });
  it("does not retry permanent errors", async () => {
    const goto = vi.fn(async () => { throw new Error("page.goto: net::ERR_CERT_AUTHORITY_INVALID"); });
    await expect(gotoWithRetry({ goto }, "u", { sleep: async () => {} })).rejects.toThrow(/CERT/);
    expect(goto).toHaveBeenCalledTimes(1);
  });
  it("stops when aborted", async () => {
    const ac = new AbortController();
    const goto = vi.fn(async () => { ac.abort(new Error("cancelled")); throw transient(); });
    await expect(gotoWithRetry({ goto }, "u", { sleep: async () => {}, signal: ac.signal })).rejects.toThrow("cancelled");
    expect(goto).toHaveBeenCalledTimes(1);
  });
});

describe("gotoWithRetry and a page that never finishes loading", () => {
  it("waits only for the document after a timeout", async () => {
    const waits: unknown[] = [];
    const page = {
      goto: async (_url: string, options?: { waitUntil?: "domcontentloaded" }) => {
        waits.push(options?.waitUntil ?? "load");
        if (!options) throw new Error("page.goto: Timeout 30000ms exceeded.");
      },
    };
    await gotoWithRetry(page, "https://jobs.example.test/1", { sleep: async () => {} });
    expect(waits).toEqual(["load", "domcontentloaded"]);
  });
});
