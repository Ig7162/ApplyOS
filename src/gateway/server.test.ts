import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import pino from "pino";
import WebSocket, { WebSocketServer } from "ws";
import { transitionApplication, updateLiveRunnerFields } from "@/db/application-transitions";
import { issueLiveViewToken } from "@/db/live-view-tokens";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { deriveRunnerSecret } from "@/lib/runner-secret";
import { createGateway, type StatusEvent } from "./server";
import { RateLimiter } from "./rate-limit";

const KEY = "k".repeat(32);
const ORIGIN = "http://localhost:3000";
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;

// Fake websockify: speaks just enough RFB 3.8 (security None) and records what the client sends.
let upstream: WebSocketServer;
let upstreamPort: number;
let received: Buffer[];
let upstreamTokens: string[];
let upstreamSockets: WebSocket[];

beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  upstream = new WebSocketServer({ port: 0, handleProtocols: () => "binary" });
  await new Promise((r) => upstream.once("listening", r));
  upstreamPort = (upstream.address() as AddressInfo).port;
  upstream.on("connection", (ws, req) => {
    upstreamTokens.push(new URL(req.url ?? "", "http://x").searchParams.get("token") ?? "");
    upstreamSockets.push(ws);
    ws.send(Buffer.from("RFB 003.008\n"));
    ws.send(Buffer.from([1, 1]));
    ws.on("message", (m) => received.push(Buffer.from(m as Buffer)));
  });
});
afterAll(async () => {
  upstream.close();
  await ctx.close();
});

const emitters = new Set<(e: StatusEvent) => void>();
const statusEvents = { subscribe: (cb: (e: StatusEvent) => void) => (emitters.add(cb), () => void emitters.delete(cb)) };
const emit = (e: StatusEvent) => emitters.forEach((cb) => cb(e));

let gw: ReturnType<typeof createGateway>;
let port: number;

async function start(over: Partial<Parameters<typeof createGateway>[0]> = {}) {
  gw = createGateway({
    db, secretKey: KEY, allowedOrigins: [ORIGIN], statusEvents, log: pino({ level: "silent" }),
    upstreamUrl: (_id, secret) => `ws://127.0.0.1:${upstreamPort}/websockify?token=${secret}`,
    limiter: new RateLimiter(1000, 1000),
    limits: { statusPollMs: 60_000 },
    ...over,
  });
  await new Promise<void>((r) => gw.server.listen(0, "127.0.0.1", r));
  port = (gw.server.address() as AddressInfo).port;
}
afterEach(() => {
  gw?.close();
  received = [];
  upstreamTokens = [];
  upstreamSockets = [];
});
received = []; upstreamTokens = []; upstreamSockets = [];

async function liveApp(awaiting = false) {
  const { app } = await seedApplication(db);
  await transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  await updateLiveRunnerFields(db, app.id, 0, { containerId: "c", runnerHost: `applyos-run-${app.id}`, vncWsPort: 6080 });
  if (awaiting) await transitionApplication(db, { id: app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "CAPTCHA" });
  return app;
}

type Result = { ws?: WebSocket; status?: number; closeCode?: number };
const connect = (id: string, token: string, opts: { origin?: string | null; protocols?: string[] } = {}) =>
  new Promise<Result>((resolve) => {
    const protocols = opts.protocols ?? ["binary", `applyos.token.${token}`];
    const headers: Record<string, string> = {};
    if (opts.origin !== null) headers.Origin = opts.origin ?? ORIGIN;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/live/${id}`, protocols, { headers });
    ws.on("open", () => resolve({ ws }));
    ws.on("unexpected-response", (_r, res) => resolve({ status: res.statusCode }));
    ws.on("error", () => {});
  });

const hello = Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([0])]);
const pointer = Buffer.from([5, 1, 0, 10, 0, 10]);
const fbReq = Buffer.from([3, 1, 0, 0, 0, 0, 5, 0, 5, 0]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const closed = (ws: WebSocket) => new Promise<number>((r) => ws.once("close", (code) => r(code)));

describe("gateway", () => {
  it("healthz", async () => {
    await start();
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(res.status).toBe(200);
  });

  it("rejects bad origin, missing token, bad token, wrong path", async () => {
    await start();
    const app = await liveApp();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    expect((await connect(app.id, token, { origin: "http://evil.example" })).status).toBe(403);
    expect((await connect(app.id, token, { origin: null })).status).toBe(403);
    expect((await connect(app.id, token, { protocols: ["binary"] })).status).toBe(401);
    expect((await connect(app.id, "wrong")).status).toBe(401);
    const bad = await new Promise<number>((r) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/nope`, ["binary"], { headers: { Origin: ORIGIN } });
      ws.on("unexpected-response", (_q, res) => r(res.statusCode ?? 0));
      ws.on("error", () => {});
    });
    expect(bad).toBe(404);
  });

  it("tokens are single use and never forwarded upstream; upstream gets the derived runner secret", async () => {
    await start();
    const app = await liveApp();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    const first = await connect(app.id, token);
    expect(first.ws).toBeDefined();
    await sleep(100);
    expect(upstreamTokens).toEqual([deriveRunnerSecret(KEY, app.id, 0)]);
    expect(upstreamTokens[0]).not.toContain(token);
    expect((await connect(app.id, token)).status).toBe(401);
    first.ws!.close();
  });

  it("VIEW: forwards the handshake and framebuffer requests but drops pointer input", async () => {
    await start();
    const app = await liveApp(true);
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    const { ws } = await connect(app.id, token);
    ws!.send(hello);
    ws!.send(pointer);
    ws!.send(fbReq);
    await sleep(200);
    expect(Buffer.concat(received).equals(Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([1]), fbReq]))).toBe(true);
    ws!.close();
  });

  it("CONTROL: forwards input only while AWAITING_HUMAN, and drops it again after the run resumes", async () => {
    await start();
    const app = await liveApp(true);
    const { token } = await issueLiveViewToken(db, app.id, "CONTROL");
    const { ws } = await connect(app.id, token);
    ws!.send(hello);
    ws!.send(pointer);
    await sleep(200);
    expect(Buffer.concat(received).includes(pointer)).toBe(true);

    received.length = 0;
    emit({ id: app.id, status: "RUNNING", attempt: 0 }); // worker resumed: human must stop driving
    ws!.send(pointer);
    ws!.send(fbReq);
    await sleep(200);
    expect(Buffer.concat(received).equals(fbReq)).toBe(true);
    ws!.close();
  });

  it("closes sessions with 4009 when the run leaves a live status", async () => {
    await start();
    const app = await liveApp();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    const { ws } = await connect(app.id, token);
    const code = closed(ws!);
    emit({ id: app.id, status: "SUBMITTED", attempt: 0 });
    expect(await code).toBe(4009);
  });

  it("closes the connection on an unsupported RFB message", async () => {
    await start();
    const app = await liveApp();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    const { ws } = await connect(app.id, token);
    const code = closed(ws!);
    ws!.send(Buffer.concat([hello, Buffer.from([250, 0, 0, 0])]));
    expect(await code).toBe(4002);
  });

  it("returns 502 when the runner is unreachable", async () => {
    await start({ upstreamUrl: () => "ws://127.0.0.1:1/websockify" });
    const app = await liveApp();
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    expect((await connect(app.id, token)).status).toBe(502);
  });

  it("refuses when the stored runner host does not match the application", async () => {
    await start();
    const app = await liveApp();
    await updateLiveRunnerFields(db, app.id, 0, { runnerHost: "applyos-run-someone-else" });
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    expect((await connect(app.id, token)).status).toBe(403);
  });

  it("limits connections per application and rate-limits by IP", async () => {
    await start({ limits: { statusPollMs: 60_000, maxConnsPerApp: 1 } });
    const app = await liveApp();
    const a = await connect(app.id, (await issueLiveViewToken(db, app.id, "VIEW")).token);
    expect(a.ws).toBeDefined();
    expect((await connect(app.id, (await issueLiveViewToken(db, app.id, "VIEW")).token)).status).toBe(429);
    a.ws!.close();
    gw.close();

    await start({ limiter: new RateLimiter(1, 0.001) });
    expect((await connect(app.id, "x")).status).toBe(401);
    expect((await connect(app.id, "x")).status).toBe(429);
  });

  it("drops CONTROL to view-only after idling", async () => {
    await start({ limits: { statusPollMs: 60_000, pingMs: 50, controlIdleMs: 100 } });
    const app = await liveApp(true);
    const { token } = await issueLiveViewToken(db, app.id, "CONTROL");
    const { ws } = await connect(app.id, token);
    ws!.send(hello);
    await sleep(400);
    received.length = 0;
    ws!.send(pointer);
    await sleep(150);
    expect(Buffer.concat(received).includes(pointer)).toBe(false);
    ws!.close();
  });
});
