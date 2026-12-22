import net from "node:net";

export type PreflightResult = { ok: true } | { ok: false; reason: string };

export interface PreflightOptions {
  /** e.g. http://egress-proxy:3128 */
  proxyUrl: string;
  /** Job site host; a CONNECT to host:443 through the proxy proves DNS and the outbound path work. */
  host: string;
  timeoutMs?: number;
}

/**
 * Proves the egress proxy is reachable AND can open a tunnel to the job host, using only a raw TCP socket:
 * `CONNECT host:443` must answer 200. Nothing is sent through the tunnel. Never throws; the reason holds no URL.
 */
export function preflightEgress(opts: PreflightOptions): Promise<PreflightResult> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const proxy = new URL(opts.proxyUrl);
  const port = Number(proxy.port || 80);
  return new Promise((resolve) => {
    let done = false;
    let buf = "";
    const socket = net.connect({ host: proxy.hostname, port });
    const finish = (r: PreflightResult) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(r);
    };
    socket.setTimeout(timeoutMs, () => finish({ ok: false, reason: `egress proxy did not answer within ${timeoutMs}ms` }));
    socket.on("error", (e: NodeJS.ErrnoException) => finish({ ok: false, reason: `egress proxy unreachable (${e.code ?? e.message})` }));
    socket.on("close", () => finish({ ok: false, reason: "egress proxy closed the connection" }));
    socket.on("connect", () => socket.write(`CONNECT ${opts.host}:443 HTTP/1.1\r\nHost: ${opts.host}:443\r\n\r\n`));
    socket.on("data", (d) => {
      buf += d.toString("latin1");
      const line = buf.split("\r\n", 1)[0];
      if (!buf.includes("\r\n")) return;
      const status = /^HTTP\/1\.[01] (\d{3})/.exec(line)?.[1];
      if (status === "200") finish({ ok: true });
      else finish({ ok: false, reason: `egress proxy could not reach the job site (HTTP ${status ?? "?"})` });
    });
  });
}

/** Hosts that bypass the proxy (dev fixtures) need no preflight. `bypass` is the `;`-separated RUNNER_PROXY_BYPASS. */
export function needsEgressPreflight(jobUrl: string, proxyUrl: string | undefined, bypass: string | undefined): string | null {
  if (!proxyUrl) return null;
  let host: string;
  try {
    host = new URL(jobUrl).hostname;
  } catch {
    return null;
  }
  const bypassed = (bypass ?? "").split(/[;,]/).map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (bypassed.includes(host.toLowerCase())) return null;
  return host;
}
