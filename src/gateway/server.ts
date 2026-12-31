import type { IncomingHttpHeaders } from "node:http";
import http from "node:http";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream";
import { eq } from "drizzle-orm";
import type { Logger } from "pino";
import WebSocket, { createWebSocketStream, WebSocketServer } from "ws";
import { applications } from "@/db/schema";
import type { Db } from "@/db/application-transitions";
import { redeemLiveViewToken, type LiveViewScope } from "@/db/live-view-tokens";
import { isSubmitLocked } from "@/db/submit-lock";
import { extendPress, recordPress } from "@/db/submit-presses";
import type { PressDevice } from "@/domain/submit-press";
import { isLive } from "@/domain/application-status";
import { deriveRunnerSecret, runnerHostName, RUNNER_WEBSOCKIFY_PORT } from "@/lib/runner-secret";
import { RateLimiter } from "./rate-limit";
import { RfbClientFilter, RfbPolicyError, type FilterMode } from "./rfb-filter";

export interface StatusEvent {
  id: string;
  status: string;
  attempt: number;
}

export interface GatewayLimits {
  controlIdleMs: number;
  maxSessionMs: number;
  maxConnsPerApp: number;
  pingMs: number;
  slowClientBytes: number;
  slowClientMs: number;
  upstreamTimeoutMs: number;
  statusPollMs: number;
}

export const DEFAULT_LIMITS: GatewayLimits = {
  controlIdleMs: 5 * 60_000,
  maxSessionMs: 30 * 60_000,
  maxConnsPerApp: 3,
  pingMs: 15_000,
  slowClientBytes: 8 * 1024 * 1024,
  slowClientMs: 10_000,
  upstreamTimeoutMs: 10_000,
  statusPollMs: 10_000,
};

/** Resolves the logged-in user from the upgrade request's headers (cookie). Null when signed out. */
export type Authenticate = (headers: IncomingHttpHeaders) => Promise<{ userId: string; device?: PressDevice } | null>;

export interface GatewayDeps {
  db: Db;
  /**
   * When set, the WebSocket upgrade also needs a valid app session, and the session's user must be
   * the user the live-view token was issued to. Leave unset only for local smoke tests (see gateway/env.ts).
   */
  authenticate?: Authenticate;
  secretKey: string;
  allowedOrigins: string[];
  /** Live status pushes (Redis pub/sub in production). The DB poll is the fallback. */
  statusEvents: { subscribe(cb: (e: StatusEvent) => void): () => void };
  log: Logger;
  /** A CONTROL session sent input (at most every few seconds per session). The worker reads it before parking a wait. */
  onControlInput?: (applicationId: string, at: number) => void;
  /** A live view is connected (said on open and on every ping), so the run keeps its browser for a while. */
  onViewer?: (applicationId: string) => void;
  upstreamUrl?: (applicationId: string, secret: string) => string;
  limiter?: RateLimiter;
  limits?: Partial<GatewayLimits>;
}

interface Session {
  appId: string;
  userId: string;
  attempt: number;
  device: PressDevice | undefined;
  scope: LiveViewScope;
  client: WebSocket;
  upstream: WebSocket;
  lastInputAt: number;
  demoted: boolean;
  closed: boolean;
  close(code: number, reason: string): void;
}

const CONTROL_INPUT_REPORT_MS = 5000;
const PATH = /^\/live\/([0-9a-f-]{36})$/i;
const TOKEN_PREFIX = "applyos.token.";

export function createGateway(deps: GatewayDeps) {
  const limits = { ...DEFAULT_LIMITS, ...deps.limits };
  const limiter = deps.limiter ?? new RateLimiter();
  const upstreamUrl =
    deps.upstreamUrl ?? ((id, secret) => `ws://${runnerHostName(id)}:${RUNNER_WEBSOCKIFY_PORT}/websockify?token=${secret}`);
  const sessions = new Map<string, Set<Session>>();
  const statusCache = new Map<string, string>();
  const attemptCache = new Map<string, number>();
  /**
   * The owner's submit lock (domain/submit-lock.ts), per application with a session. The site's own Submit button is
   * one click away for anyone with control, so a locked application is view-only. Anything but a known `false` is locked.
   */
  const lockCache = new Map<string, boolean>();
  let lockReads = 0;
  const newestLockRead = new Map<string, number>();

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, handleProtocols: (p) => (p.has("binary") ? "binary" : false) });

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/healthz") res.writeHead(200).end("ok");
    else res.writeHead(404).end();
  });

  const deny = (socket: Duplex, code: number, text: string) => {
    socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  /** Read again on every status message and poll. A failed read means unknown, so view-only until the next one works. */
  const refreshLock = async (appId: string, userId: string) => {
    const read = ++lockReads;
    newestLockRead.set(appId, read);
    try {
      const locked = await isSubmitLocked(deps.db, userId);
      if (sessions.has(appId) && newestLockRead.get(appId) === read) lockCache.set(appId, locked);
    } catch (e) {
      if (newestLockRead.get(appId) === read) lockCache.delete(appId);
      deps.log.warn({ err: e }, "submit lock read failed");
    }
  };

  const effectiveMode = (s: Session): FilterMode =>
    s.scope === "CONTROL" && !s.demoted && lockCache.get(s.appId) === false && statusCache.get(s.appId) === "AWAITING_HUMAN" ? "CONTROL" : "VIEW";

  const closeApp = (appId: string, code: number, reason: string) => {
    for (const s of [...(sessions.get(appId) ?? [])]) s.close(code, reason);
  };

  const onStatus = (e: StatusEvent) => {
    // The worker publishes every application's status changes. The caches only mean something while a session exists
    // (the upgrade path seeds them from the redeemed row), so ignore the rest or they would grow forever.
    if (!sessions.has(e.id)) return;
    statusCache.set(e.id, e.status);
    if (!isLive(e.status as never)) closeApp(e.id, 4009, "run ended");
    else if (attemptCache.has(e.id) && attemptCache.get(e.id) !== e.attempt) closeApp(e.id, 4009, "new attempt");
    const [open] = sessions.get(e.id) ?? [];
    if (open) void refreshLock(e.id, open.userId);
  };
  const unsubscribe = deps.statusEvents.subscribe(onStatus);

  // Fallback poll for apps that currently have sessions.
  const poll = setInterval(async () => {
    for (const appId of sessions.keys()) {
      try {
        const [row] = await deps.db
          .select({ status: applications.status, attempt: applications.attemptCount })
          .from(applications)
          .where(eq(applications.id, appId));
        if (!row) closeApp(appId, 4009, "run ended");
        else onStatus({ id: appId, status: row.status, attempt: row.attempt });
      } catch (e) {
        lockCache.delete(appId); // the lock was not read either
        deps.log.warn({ err: e }, "status poll failed");
      }
    }
  }, limits.statusPollMs);
  poll.unref();

  server.on("upgrade", async (req, socket, head) => {
    try {
      const match = PATH.exec(new URL(req.url ?? "", "http://x").pathname);
      if (!match) return deny(socket, 404, "Not Found");
      const appId = match[1].toLowerCase();

      const origin = req.headers.origin;
      if (!origin || !deps.allowedOrigins.includes(origin)) return deny(socket, 403, "Forbidden");

      const ip = req.socket.remoteAddress ?? "unknown";
      if (!limiter.allow(ip)) return deny(socket, 429, "Too Many Requests");

      const protocols = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((s) => s.trim());
      const token = protocols.find((p) => p.startsWith(TOKEN_PREFIX))?.slice(TOKEN_PREFIX.length);
      if (!token || !protocols.includes("binary")) return deny(socket, 401, "Unauthorized");

      if ((sessions.get(appId)?.size ?? 0) >= limits.maxConnsPerApp) return deny(socket, 429, "Too Many Requests");

      // Check the session before redeeming so a request without one cannot burn the single-use token.
      const who = deps.authenticate ? await deps.authenticate(req.headers) : null;
      if (deps.authenticate && !who) return deny(socket, 401, "Unauthorized");

      // Scope the redeem to the session's user so someone else holding a leaked token cannot consume it.
      const redeemed = await redeemLiveViewToken(deps.db, appId, token, who?.userId);
      if (!redeemed) return deny(socket, 401, "Unauthorized");
      if (who && redeemed.userId !== who.userId) return deny(socket, 403, "Forbidden");
      // Never trust DB fields to steer the connection; they must match what we would compute ourselves.
      if (redeemed.runnerHost !== runnerHostName(appId) || redeemed.vncWsPort !== RUNNER_WEBSOCKIFY_PORT) {
        return deny(socket, 403, "Forbidden");
      }

      const secret = deriveRunnerSecret(deps.secretKey, appId, redeemed.attemptCount);
      const upstream = new WebSocket(upstreamUrl(appId, secret), "binary", { handshakeTimeout: limits.upstreamTimeoutMs });
      let locked: boolean;
      try {
        await new Promise<void>((resolve, reject) => {
          upstream.once("open", resolve);
          upstream.once("error", reject);
          upstream.once("unexpected-response", () => reject(new Error("upstream rejected")));
        });
        locked = await isSubmitLocked(deps.db, redeemed.userId);
      } catch {
        upstream.terminate();
        return deny(socket, 502, "Bad Gateway");
      }

      statusCache.set(appId, redeemed.status);
      attemptCache.set(appId, redeemed.attemptCount);

      wss.handleUpgrade(req, socket, head, (client) => {
        // A read made for a session already open here is at least as new: it stands.
        if (!lockCache.has(appId)) lockCache.set(appId, locked);
        attach({ appId, userId: redeemed.userId, attempt: redeemed.attemptCount, scope: redeemed.scope, device: who?.device }, client, upstream);
        void refreshLock(appId, redeemed.userId);
      });
    } catch (e) {
      deps.log.error({ err: e }, "upgrade failed");
      deny(socket, 500, "Internal Server Error");
    }
  });

  function attach(who: Pick<Session, "appId" | "userId" | "attempt" | "scope" | "device">, client: WebSocket, upstream: WebSocket) {
    const { appId, scope } = who;
    const timers: NodeJS.Timeout[] = [];
    const session: Session = {
      ...who, client, upstream, lastInputAt: Date.now(), demoted: false, closed: false,
      close(code, reason) {
        if (session.closed) return;
        session.closed = true;
        timers.forEach(clearInterval);
        timers.forEach(clearTimeout);
        const set = sessions.get(appId);
        set?.delete(session);
        if (set && set.size === 0) {
          sessions.delete(appId);
          statusCache.delete(appId);
          attemptCache.delete(appId);
          lockCache.delete(appId);
          newestLockRead.delete(appId);
        }
        // Close the client gracefully first so it receives the close code; tear the runner side down once it is gone.
        const hardStop = setTimeout(() => { client.terminate(); upstream.terminate(); }, 1000);
        hardStop.unref();
        client.once("close", () => { clearTimeout(hardStop); upstream.terminate(); });
        try { client.close(code, reason.slice(0, 100)); } catch { /* already closed */ }
        if (client.readyState === WebSocket.CLOSED) { clearTimeout(hardStop); upstream.terminate(); }
        deps.log.info({ applicationId: appId, scope, code }, "live view closed");
      },
    };
    if (!sessions.has(appId)) sessions.set(appId, new Set());
    sessions.get(appId)!.add(session);
    deps.log.info({ applicationId: appId, scope }, "live view opened");
    deps.onViewer?.(appId);

    let reportedAt = 0;
    // The record of which device was at the controls. One row per session, its end moved along as input goes on.
    let press: Promise<string | null> | null = null;
    const noteInput = (at: Date) => {
      const failed = (e: unknown) => (deps.log.warn({ err: e }, "could not record who had control"), null);
      press = press
        ? press.then(async (id) => (id ? (await extendPress(deps.db, id, at), id) : null)).catch(failed)
        : recordPress(deps.db, { userId: who.userId, applicationId: appId, attempt: who.attempt, kind: "CONTROL", device: who.device, at }).catch(failed);
    };
    const filter = new RfbClientFilter({
      getMode: () => effectiveMode(session),
      onInputForwarded: () => {
        session.lastInputAt = Date.now();
        if (session.lastInputAt - reportedAt < CONTROL_INPUT_REPORT_MS) return;
        reportedAt = session.lastInputAt;
        deps.onControlInput?.(appId, reportedAt);
        noteInput(new Date(reportedAt));
      },
      onViolation: (err) => session.close(err.code, err.message),
    });
    const c = createWebSocketStream(client);
    const u = createWebSocketStream(upstream);
    const onErr = (err?: Error | null) => {
      if (!err) return session.close(1000, "closed");
      if (err instanceof RfbPolicyError) return session.close(err.code, err.message);
      session.close(1011, "relay error");
    };
    pipeline(c, filter, u, onErr);
    pipeline(u, c, onErr);
    client.on("close", () => session.close(1000, "client closed"));
    upstream.on("close", () => session.close(1001, "runner closed"));

    // Heartbeat, slow-client guard, CONTROL idle demotion.
    let alive = true;
    client.on("pong", () => { alive = true; });
    let slowSince = 0;
    timers.push(setInterval(() => {
      if (!alive) return session.close(1001, "ping timeout");
      deps.onViewer?.(appId);
      alive = false;
      client.ping();
      if (client.bufferedAmount > limits.slowClientBytes) {
        slowSince ||= Date.now();
        if (Date.now() - slowSince > limits.slowClientMs) session.close(4008, "client too slow");
      } else slowSince = 0;
      if (scope === "CONTROL" && !session.demoted && Date.now() - session.lastInputAt > limits.controlIdleMs) {
        session.demoted = true; // drop to view-only after idling
      }
    }, limits.pingMs));
    timers.push(setTimeout(() => session.close(4010, "max session length"), limits.maxSessionMs));
  }

  return {
    server,
    /** Test-only: how many applications have cached status/attempt entries. Must be 0 when no session is open. */
    trackedApplicationCount: () => new Set([...statusCache.keys(), ...attemptCache.keys(), ...lockCache.keys(), ...newestLockRead.keys()]).size,
    close() {
      clearInterval(poll);
      unsubscribe();
      for (const set of sessions.values()) for (const s of [...set]) s.close(1001, "gateway shutting down");
      wss.close();
      server.close();
    },
  };
}
