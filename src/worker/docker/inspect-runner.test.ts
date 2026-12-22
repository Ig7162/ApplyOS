import http from "node:http";
import type { AddressInfo } from "node:net";
import type Docker from "dockerode";
import { describe, expect, it, vi } from "vitest";
import { createDockerClient } from "./client";

function frame(stream: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

function fakeDocker(container: { inspect: () => Promise<unknown>; logs: (options: unknown) => Promise<Buffer> }): Docker {
  return { getContainer: vi.fn(() => container) } as unknown as Docker;
}

describe("inspectRunner", () => {
  it("returns parsed state and a de-multiplexed, redacted, truncated log tail", async () => {
    const secret = "a".repeat(16) + "0123456789abcdef".repeat(2);
    const filler = "x ".repeat(900);
    const logs = Buffer.concat([
      frame(1, `${filler}\n`),
      frame(2, `token=${secret} \u001b[31mred\u001b[0m\r\nfatal: chromium\u0007 crashed\n`),
    ]);
    const logsFn = vi.fn(async () => logs);
    const client = createDockerClient(
      fakeDocker({ inspect: async () => ({ State: { Status: "exited", ExitCode: 1, OOMKilled: false } }), logs: logsFn }),
    );

    const out = await client.inspectRunner("abc");

    expect(out.status).toBe("exited");
    expect(out.exitCode).toBe(1);
    expect(out.oomKilled).toBe(false);
    expect(logsFn).toHaveBeenCalledWith({ stdout: true, stderr: true, tail: 40, follow: false });
    expect(out.logTail.length).toBeLessThanOrEqual(1200);
    expect(out.logTail).toContain("token=[redacted] red");
    expect(out.logTail).not.toContain(secret);
    expect(out.logTail).toContain("fatal: chromium  crashed");
    expect(out.logTail).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u001b]/);
    expect(out.logTail).not.toContain("\u0001");
  });

  it("reads raw (TTY) logs that have no multiplexing headers", async () => {
    const client = createDockerClient(
      fakeDocker({ inspect: async () => ({ State: { Status: "running", ExitCode: 0, OOMKilled: true } }), logs: async () => Buffer.from("plain output\n") }),
    );
    expect(await client.inspectRunner("abc")).toEqual({ status: "running", exitCode: 0, oomKilled: true, logTail: "plain output" });
  });

  it("never throws when inspect rejects", async () => {
    const client = createDockerClient(fakeDocker({ inspect: async () => { throw new Error("boom"); }, logs: async () => Buffer.alloc(0) }));
    expect(await client.inspectRunner("abc")).toEqual({ status: "unknown", exitCode: null, oomKilled: false, logTail: "" });
  });

  it("never throws when logs rejects", async () => {
    const client = createDockerClient(
      fakeDocker({ inspect: async () => ({ State: { Status: "exited", ExitCode: 2, OOMKilled: false } }), logs: async () => { throw new Error("no logs"); } }),
    );
    expect(await client.inspectRunner("abc")).toEqual({ status: "unknown", exitCode: null, oomKilled: false, logTail: "" });
  });
});

describe("runnerAddress", () => {
  const withNets = (Networks: unknown) => createDockerClient(fakeDocker({ inspect: async () => ({ NetworkSettings: { Networks } }), logs: async () => Buffer.alloc(0) }));

  it("returns the IPv4 on the requested network", async () => {
    expect(await withNets({ applyos_runners: { IPAddress: "172.30.0.7" } }).runnerAddress("abc", "applyos_runners")).toBe("172.30.0.7");
  });
  it("returns null for a missing network", async () => {
    expect(await withNets({ other: { IPAddress: "172.30.0.7" } }).runnerAddress("abc", "applyos_runners")).toBeNull();
  });
  it("returns null for an empty IP", async () => {
    expect(await withNets({ applyos_runners: { IPAddress: "" } }).runnerAddress("abc", "applyos_runners")).toBeNull();
  });
  it("returns null for a non-IPv4 value", async () => {
    expect(await withNets({ applyos_runners: { IPAddress: "fe80::1" } }).runnerAddress("abc", "applyos_runners")).toBeNull();
    expect(await withNets({ applyos_runners: { IPAddress: "300.1.1.1" } }).runnerAddress("abc", "applyos_runners")).toBeNull();
  });
  it("returns null when inspect rejects", async () => {
    const client = createDockerClient(fakeDocker({ inspect: async () => { throw new Error("boom"); }, logs: async () => Buffer.alloc(0) }));
    expect(await client.runnerAddress("abc", "applyos_runners")).toBeNull();
  });
});

describe("waitHealthy with isAlive", () => {
  it("fails fast when the container is not alive instead of waiting for the timeout", async () => {
    const client = createDockerClient({} as Docker);
    const started = Date.now();
    await expect(client.waitHealthy("http://127.0.0.1:1/healthz", 20_000, undefined, async () => false)).rejects.toThrow(/not running/);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("probes immediately: a healthy endpoint returns without any poll delay", async () => {
    const server = http.createServer((_q, r) => r.writeHead(200).end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as AddressInfo).port;
      const started = Date.now();
      await createDockerClient({} as Docker).waitHealthy(`http://127.0.0.1:${port}/healthz`, 10_000);
      expect(Date.now() - started).toBeLessThan(200);
    } finally {
      server.close();
    }
  });
});
