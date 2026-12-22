import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { createCdpGuard } from "./cdp-guard.mjs";

const SECRET = "s3cret-value";
let chrome: http.Server;
let guard: http.Server;
let chromePort: number;
let guardPort: number;
let upstreamHeaders: http.IncomingHttpHeaders | undefined;

beforeAll(async () => {
  chrome = http.createServer((req, res) => {
    if (req.url === "/json/version") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${chromePort}/devtools/browser/abc` }));
    } else res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ noServer: true });
  chrome.on("upgrade", (req, socket, head) => {
    upstreamHeaders = req.headers;
    if (req.url !== "/devtools/browser/abc") return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => ws.on("message", (m) => ws.send(`echo:${m}`)));
  });
  await new Promise<void>((r) => chrome.listen(0, "127.0.0.1", r));
  chromePort = (chrome.address() as AddressInfo).port;

  guard = createCdpGuard({ secret: SECRET, chromeHost: "127.0.0.1", chromePort });
  await new Promise<void>((r) => guard.listen(0, "127.0.0.1", r));
  guardPort = (guard.address() as AddressInfo).port;
});
afterAll(() => {
  chrome.close();
  guard.close();
});

const open = (headers: Record<string, string>, path = "/cdp") =>
  new Promise<{ ws?: WebSocket; status?: number }>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${guardPort}${path}`, { headers });
    ws.on("open", () => resolve({ ws }));
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("error", () => {});
  });

describe("cdp-guard", () => {
  it("healthz is 200 when Chrome answers", async () => {
    const status = await new Promise<number>((r) => http.get({ port: guardPort, path: "/healthz" }, (res) => r(res.statusCode ?? 0)));
    expect(status).toBe(200);
  });
  it("rejects missing and wrong bearer tokens with 401", async () => {
    expect((await open({})).status).toBe(401);
    expect((await open({ Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await open({ Authorization: "Bearer " + SECRET + "x" })).status).toBe(401);
  });
  it("rejects other paths with 404", async () => {
    expect((await open({ Authorization: `Bearer ${SECRET}` }, "/devtools/browser/abc")).status).toBe(404);
  });
  it("proxies with a valid token, rewriting Host and stripping Origin/Authorization", async () => {
    const { ws } = await open({ Authorization: `Bearer ${SECRET}`, Origin: "http://evil.example" });
    expect(ws).toBeDefined();
    const reply = await new Promise<string>((resolve) => {
      ws!.on("message", (m) => resolve(String(m)));
      ws!.send("ping");
    });
    expect(reply).toBe("echo:ping");
    expect(upstreamHeaders?.host).toBe(`127.0.0.1:${chromePort}`);
    expect(upstreamHeaders?.origin).toBeUndefined();
    expect(upstreamHeaders?.authorization).toBeUndefined();
    ws!.close();
  });

  it("answers 503 (and keeps serving) when Chrome returns 200 with invalid JSON", async () => {
    const badChrome = http.createServer((_req, res) => res.writeHead(200, { "content-type": "application/json" }).end("<html>not json"));
    await new Promise<void>((r) => badChrome.listen(0, "127.0.0.1", r));
    const badGuard = createCdpGuard({ secret: SECRET, chromeHost: "127.0.0.1", chromePort: (badChrome.address() as AddressInfo).port });
    await new Promise<void>((r) => badGuard.listen(0, "127.0.0.1", r));
    const port = (badGuard.address() as AddressInfo).port;
    try {
      const health = () => new Promise<number>((r) => http.get({ port, path: "/healthz" }, (res) => r(res.statusCode ?? 0)));
      expect(await health()).toBe(503);
      expect(await health()).toBe(503); // still alive after the first bad response
    } finally {
      badGuard.close();
      badChrome.close();
    }
  });

  it("answers 503 within the timeout when Chrome accepts the request but never responds", async () => {
    const hung = http.createServer(() => {});
    await new Promise<void>((r) => hung.listen(0, "127.0.0.1", r));
    const g = createCdpGuard({ secret: SECRET, chromeHost: "127.0.0.1", chromePort: (hung.address() as AddressInfo).port, chromeTimeoutMs: 200 });
    await new Promise<void>((r) => g.listen(0, "127.0.0.1", r));
    const port = (g.address() as AddressInfo).port;
    try {
      const started = Date.now();
      const status = await new Promise<number>((r) => http.get({ port, path: "/healthz" }, (res) => r(res.statusCode ?? 0)));
      expect(status).toBe(503);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      g.close();
      hung.closeAllConnections();
      hung.close();
    }
  });
});
