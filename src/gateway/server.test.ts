import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import pino from "pino";
import WebSocket, { WebSocketServer } from "ws";
import { transitionApplication, updateLiveRunnerFields } from "@/db/application-transitions";
import { issueLiveViewToken, redeemLiveViewToken } from "@/db/live-view-tokens";
import { saveSubmitLock } from "@/db/submit-lock";
import { listPresses } from "@/db/submit-presses";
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
    const inputs: string[] = [];
    await start({ onControlInput: (id) => inputs.push(id) });
    const app = await liveApp(true);
    const { token } = await issueLiveViewToken(db, app.id, "CONTROL");
    const { ws } = await connect(app.id, token);
    ws!.send(hello);
    ws!.send(pointer);
    await sleep(200);
    expect(Buffer.concat(received).includes(pointer)).toBe(true);
    expect(inputs).toEqual([app.id]);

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

  it("ignores status events for applications nobody is watching", async () => {
    await start();
    const app = await liveApp();
    emit({ id: app.id, status: "RUNNING", attempt: 0 });
    emit({ id: "00000000-0000-4000-8000-000000000001", status: "SUBMITTED", attempt: 3 });
    expect(gw.trackedApplicationCount()).toBe(0);

    // A watched app is tracked while its session is open and released when it closes.
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    const { ws } = await connect(app.id, token);
    expect(gw.trackedApplicationCount()).toBe(1);
    const code = closed(ws!);
    emit({ id: app.id, status: "SUBMITTED", attempt: 0 });
    expect(await code).toBe(4009);
    expect(gw.trackedApplicationCount()).toBe(0);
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

describe("submit lock", () => {
  const control = async (app: { id: string }) => {
    const { ws } = await connect(app.id, (await issueLiveViewToken(db, app.id, "CONTROL")).token);
    ws!.send(hello);
    return ws!;
  };
  const passes = async (ws: WebSocket) => {
    received.length = 0;
    ws.send(pointer);
    ws.send(fbReq);
    await sleep(200);
    expect(Buffer.concat(received).includes(fbReq)).toBe(true); // still watching
    return Buffer.concat(received).includes(pointer);
  };

  it("a locked user's CONTROL session only watches, and leaves no record of control", async () => {
    await start();
    const app = await liveApp(true);
    await saveSubmitLock(db, app.userId, true);
    const ws = await control(app);
    expect(await passes(ws)).toBe(false);
    expect(await listPresses(db, app.userId, app.id)).toEqual([]);
    ws.close();
  });

  it("turning it on takes control away from an open session, and off gives it back", async () => {
    await start();
    const app = await liveApp(true);
    const ws = await control(app);
    expect(await passes(ws)).toBe(true);
    const say = async (locked: boolean) => {
      await saveSubmitLock(db, app.userId, locked);
      emit({ id: app.id, status: "AWAITING_HUMAN", attempt: 0 }); // what the switch publishes
      await sleep(100);
    };
    await say(true);
    expect(await passes(ws)).toBe(false);
    await say(false);
    expect(await passes(ws)).toBe(true);
    ws.close();
  });

  it("notices without a message, by its own poll", async () => {
    await start({ limits: { statusPollMs: 50 } });
    const app = await liveApp(true);
    const ws = await control(app);
    await saveSubmitLock(db, app.userId, true);
    await sleep(200);
    expect(await passes(ws)).toBe(false);
    ws.close();
  });

  it("only watches while the lock cannot be read, and takes control up again once it can", async () => {
    let failing = false;
    const flaky = new Proxy(db, {
      get(target, key) {
        if (failing && key === "select") throw new Error("database away");
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await start({ db: flaky, limits: { statusPollMs: 50 } });
    const app = await liveApp(true);
    const ws = await control(app);
    expect(await passes(ws)).toBe(true);
    failing = true;
    await sleep(200);
    expect(await passes(ws)).toBe(false);
    failing = false;
    await sleep(200);
    expect(await passes(ws)).toBe(true);
    // The status is known here, and only the lock's own read fails.
    gw.close();
    await start({ db: flaky });
    const second = await control(app);
    failing = true;
    emit({ id: app.id, status: "AWAITING_HUMAN", attempt: 0 });
    await sleep(100);
    expect(await passes(second)).toBe(false);
    second.close();
  });

  it("one user's lock does not touch another's", async () => {
    await start();
    const [locked, free] = [await liveApp(true), await liveApp(true)];
    await saveSubmitLock(db, locked.userId, true);
    const ws = await control(free);
    expect(await passes(ws)).toBe(true);
    ws.close();
  });
});

describe("who had control", () => {
  it("records the device once per session, from the first input", async () => {
    const app = await liveApp(true);
    const device = { sessionId: "00000000-0000-4000-8000-000000000002", signedInAt: new Date("2026-12-27T15:00:00Z"), device: "Safari on an iPhone" };
    await start({ authenticate: async () => ({ userId: app.userId, device }) });
    const { ws } = await connect(app.id, (await issueLiveViewToken(db, app.id, "CONTROL")).token);
    ws!.send(hello);
    await sleep(100);
    expect(await listPresses(db, app.userId, app.id)).toEqual([]);
    ws!.send(pointer);
    ws!.send(pointer);
    await sleep(200);
    expect(await listPresses(db, app.userId, app.id)).toMatchObject([{ kind: "CONTROL", device: "Safari on an iPhone", signedInAt: device.signedInAt }]);
    ws!.close();
  });
});

describe("gateway session check", () => {
  const COOKIE = "applyos.session_token=abc";
  const connectWithCookie = (id: string, token: string, cookie?: string) =>
    new Promise<Result>((resolve) => {
      const headers: Record<string, string> = { Origin: ORIGIN };
      if (cookie) headers.Cookie = cookie;
      const ws = new WebSocket(`ws://127.0.0.1:${port}/live/${id}`, ["binary", `applyos.token.${token}`], { headers });
      ws.on("open", () => resolve({ ws }));
      ws.on("unexpected-response", (_r, res) => resolve({ status: res.statusCode }));
      ws.on("error", () => {});
    });

  it("rejects a missing or unknown session before redeeming the token, then accepts the owner", async () => {
    const app = await liveApp();
    await start({ authenticate: async (h) => (h.cookie === COOKIE ? { userId: app.userId } : null) });
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");

    expect((await connectWithCookie(app.id, token)).status).toBe(401);
    expect((await connectWithCookie(app.id, token, "other=1")).status).toBe(401);
    // The failed attempts above must not have consumed the single-use token.
    const ok = await connectWithCookie(app.id, token, COOKIE);
    expect(ok.ws).toBeDefined();
    ok.ws?.close();
  });

  it("rejects a session that belongs to a different user than the token", async () => {
    const app = await liveApp();
    await start({ authenticate: async () => ({ userId: "00000000-0000-4000-8000-000000000000" }) });
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    // Refused at the redeem itself, so the owner's single-use token is not burned.
    expect((await connectWithCookie(app.id, token, COOKIE)).status).toBe(401);
    expect(await redeemLiveViewToken(db, app.id, token, app.userId)).not.toBeNull();
  });

  it("treats an authenticator that throws as a server error, never as access", async () => {
    const app = await liveApp();
    await start({ authenticate: async () => { throw new Error("boom"); } });
    const { token } = await issueLiveViewToken(db, app.id, "VIEW");
    const r = await connectWithCookie(app.id, token, COOKIE);
    expect(r.ws).toBeUndefined();
    expect(r.status).toBe(500);
  });
});

