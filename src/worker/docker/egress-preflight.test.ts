import net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { needsEgressPreflight, preflightEgress } from "./egress-preflight";

const servers: net.Server[] = [];
afterEach(() => { for (const s of servers.splice(0)) s.close(); });

async function fakeProxy(onConnect: (sock: net.Socket, req: string) => void): Promise<string> {
  const server = net.createServer((sock) => {
    sock.once("data", (d) => onConnect(sock, d.toString()));
    sock.on("error", () => {});
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
}

describe("preflightEgress", () => {
  it("passes when the proxy tunnels to the host", async () => {
    let seen = "";
    const proxyUrl = await fakeProxy((s, req) => { seen = req; s.write("HTTP/1.1 200 Connection established\r\n\r\n"); });
    expect(await preflightEgress({ proxyUrl, host: "job-boards.greenhouse.io" })).toEqual({ ok: true });
    expect(seen.startsWith("CONNECT job-boards.greenhouse.io:443 HTTP/1.1")).toBe(true);
  });
  it("fails with the proxy's status when it cannot reach the host", async () => {
    const proxyUrl = await fakeProxy((s) => s.write("HTTP/1.1 503 Service Unavailable\r\n\r\n"));
    expect(await preflightEgress({ proxyUrl, host: "x.example" })).toEqual({ ok: false, reason: expect.stringContaining("HTTP 503") });
  });
  it("fails when nothing listens", async () => {
    const s = net.createServer();
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const port = (s.address() as net.AddressInfo).port;
    await new Promise((r) => s.close(r));
    const res = await preflightEgress({ proxyUrl: `http://127.0.0.1:${port}`, host: "x.example" });
    expect(res.ok).toBe(false);
  });
  it("times out when the proxy is silent", async () => {
    const proxyUrl = await fakeProxy(() => {});
    const res = await preflightEgress({ proxyUrl, host: "x.example", timeoutMs: 150 });
    expect(res).toEqual({ ok: false, reason: expect.stringContaining("did not answer") });
  });
});

describe("needsEgressPreflight", () => {
  it("returns the host to probe", () => {
    expect(needsEgressPreflight("https://job-boards.greenhouse.io/a/jobs/1", "http://egress-proxy:3128", undefined)).toBe("job-boards.greenhouse.io");
  });
  it("skips without a proxy, for bypassed hosts and for bad URLs", () => {
    expect(needsEgressPreflight("https://a.io/x", undefined, undefined)).toBeNull();
    expect(needsEgressPreflight("http://fixtures/job/1", "http://egress-proxy:3128", "fixtures")).toBeNull();
    expect(needsEgressPreflight("not a url", "http://egress-proxy:3128", undefined)).toBeNull();
  });
});
