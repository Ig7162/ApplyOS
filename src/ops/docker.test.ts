import { createServer, type Server } from "node:http";
import Docker from "dockerode";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createOpsDocker, decodeDockerLogs } from "./docker";

/**
 * ops-docker-proxy (docker-compose.yml) is read-only apart from restarts: CONTAINERS=1, IMAGES=1, POST=0,
 * ALLOW_RESTARTS=1, ALLOW_LOGS=1. If the ops client starts using anything else, this fails and the proxy settings must be reviewed.
 */
let server: Server;
const seen: string[] = [];
const logQueries: Record<string, string>[] = [];

/** One frame of Docker's multiplexed (non-TTY) log stream. */
function frame(stream: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "").replace(/^\/v[\d.]+/, "").split("?")[0] ?? "";
    seen.push(`${req.method} ${path}`);
    req.resume();
    const json = (body: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (path === "/containers/json") json([{ Id: "c1", Labels: { "com.docker.compose.service": "worker" } }]);
    else if (path.endsWith("/logs")) {
      logQueries.push(Object.fromEntries(new URL(req.url ?? "", "http://x").searchParams));
      res.writeHead(200).end(Buffer.concat([frame(1, "hello\n"), frame(2, `${"é".repeat(200)}\n`)]));
    }
    else if (path.startsWith("/containers/") && path.endsWith("/json")) {
      json({ Config: { Labels: { "com.docker.compose.project": "applyos" } }, State: { Status: "running", Health: { Status: "healthy" }, StartedAt: "2026-12-22T00:00:00Z" } });
    } else if (path.startsWith("/images/")) json({ Id: "sha256:1" });
    else res.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("ops docker client", () => {
  it("only reads and restarts", async () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    vi.stubEnv("DOCKER_HOST", `tcp://127.0.0.1:${address.port}`);
    const ops = createOpsDocker(new Docker(), "self");

    expect(await ops.listServices()).toMatchObject([{ id: "c1", service: "worker", health: "healthy" }]);
    await ops.restart("c1");
    expect(await ops.imageExists("applyos-runner:dev")).toBe(true);
    expect(await ops.logs("c1", 10, 1700000000)).toBe(`hello\n${"é".repeat(200)}\n`);
    expect(logQueries).toEqual([{ stdout: "true", stderr: "true", tail: "10", follow: "false", since: "1700000000" }]);

    expect([...new Set(seen)].sort()).toEqual(
      [
        "GET /containers/c1/json",
        "GET /containers/c1/logs",
        "GET /containers/json",
        "GET /containers/self/json",
        "GET /images/applyos-runner:dev/json",
        "POST /containers/c1/restart",
      ].sort(),
    );
  });
});

describe("decodeDockerLogs", () => {
  it("handles multiplexed, raw TTY, string and JSON-parsed bodies", () => {
    expect(decodeDockerLogs(Buffer.concat([frame(1, "a"), frame(2, "b\n")]))).toBe("ab\n");
    expect(decodeDockerLogs(Buffer.from("plain tty text\n"))).toBe("plain tty text\n");
    expect(decodeDockerLogs("already text\n")).toBe("already text\n");
    expect(decodeDockerLogs({ msg: "one line" })).toBe('{"msg":"one line"}');
  });
});
