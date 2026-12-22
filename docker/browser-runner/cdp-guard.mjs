// Token-checking proxy in front of Chromium's unauthenticated CDP port (127.0.0.1:9222).
// Node standard library only. Exported factory is used by tests; runs as a server when executed directly.
import http from "node:http";
import net from "node:net";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

export function createCdpGuard({ secret, chromeHost = "127.0.0.1", chromePort = 9222, chromeTimeoutMs = 3000 }) {
  const expected = Buffer.from(`Bearer ${secret}`);

  const authorized = (header) => {
    if (typeof header !== "string") return false;
    const got = Buffer.from(header);
    return got.length === expected.length && timingSafeEqual(got, expected);
  };

  const chromeJson = (path) =>
    new Promise((resolve, reject) => {
      const req = http
        .get({ host: chromeHost, port: chromePort, path, headers: { Host: `127.0.0.1:${chromePort}` } }, (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => {
            if (res.statusCode !== 200) return reject(new Error(`status ${res.statusCode}`));
            // A throw inside this event handler would be an uncaught exception that kills the guard (and with it the
            // runner container), so turn a bad body into a rejection the callers already handle.
            try {
              resolve(JSON.parse(body));
            } catch (e) {
              reject(e);
            }
          });
        })
        .on("error", reject);
      // Covers connect and response: a wedged Chrome must not hang /healthz or a CDP upgrade.
      req.setTimeout(chromeTimeoutMs, () => req.destroy(new Error(`chrome timeout after ${chromeTimeoutMs}ms`)));
    });

  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      try {
        await chromeJson("/json/version");
        res.writeHead(200).end();
      } catch {
        res.writeHead(503).end();
      }
      return;
    }
    res.writeHead(404).end();
  });

  server.on("upgrade", async (req, socket, head) => {
    const reject = (code, text) => {
      socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (req.url !== "/cdp") return reject(404, "Not Found");
    if (!authorized(req.headers.authorization)) return reject(401, "Unauthorized");
    try {
      const version = await chromeJson("/json/version");
      const wsPath = new URL(version.webSocketDebuggerUrl).pathname;
      const upstream = net.connect(chromePort, chromeHost, () => {
        // Rewrite request line and Host (Chrome rejects non-localhost Host), drop Origin and Authorization.
        const headers = { ...req.headers, host: `127.0.0.1:${chromePort}` };
        delete headers.origin;
        delete headers.authorization;
        let raw = `GET ${wsPath} HTTP/1.1\r\n`;
        for (const [k, v] of Object.entries(headers)) raw += `${k}: ${v}\r\n`;
        upstream.write(raw + "\r\n");
        if (head.length) upstream.write(head);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
      socket.on("close", () => upstream.destroy());
    } catch {
      reject(502, "Bad Gateway");
    }
  });
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const secret = process.env.CDP_GUARD_SECRET;
  if (!secret) {
    console.error("CDP_GUARD_SECRET is required");
    process.exit(1);
  }
  createCdpGuard({ secret }).listen(9223, "0.0.0.0");
}
