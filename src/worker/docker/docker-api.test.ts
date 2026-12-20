import { createServer, type Server } from "node:http";
import Docker from "dockerode";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDockerClient } from "./client";
import { buildRunnerContainerSpec } from "./spec";

/**
 * The Docker socket proxy (docker-compose.yml, service docker-proxy) only allows container lifecycle calls. This test
 * records every Docker API call the worker's client makes against a fake daemon reached through DOCKER_HOST, the same
 * way the worker reaches the proxy. If the client starts using anything else (pull, exec, volumes...), this fails, and
 * the proxy settings must be reviewed on purpose rather than discovered in production.
 */

/** What docker-proxy permits for the worker (CONTAINERS=1, POST=1). Keep in step with docker-compose.yml. */
const ALLOWED = ["DELETE /containers/abc123", "GET /containers/json", "POST /containers/abc123/start", "POST /containers/abc123/stop", "POST /containers/create"];

let server: Server;
const seen: string[] = [];
let createUrl = "";
let createBody = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = (req.url ?? "").replace(/^\/v[\d.]+/, "").split("?")[0] ?? "";
    seen.push(`${req.method} ${path}`);
    if (req.method === "POST" && path === "/containers/create") {
      createUrl = req.url ?? "";
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => { createBody = Buffer.concat(chunks).toString("utf8"); });
    } else {
      req.resume();
    }
    if (req.method === "POST" && path === "/containers/create") {
      res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ Id: "abc123", Warnings: [] }));
    } else if (req.method === "GET" && path === "/containers/json") {
      res.writeHead(200, { "content-type": "application/json" }).end("[]");
    } else {
      res.writeHead(204).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("docker client through DOCKER_HOST", () => {
  it("reaches a TCP Docker endpoint and only uses calls the socket proxy allows", async () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    vi.stubEnv("DOCKER_HOST", `tcp://127.0.0.1:${address.port}`);

    const client = createDockerClient(new Docker());
    const spec = buildRunnerContainerSpec({
      applicationId: "11111111-1111-1111-1111-111111111111",
      attempt: 1,
      cfg: {
        image: "applyos-runner:test", network: "applyos_runners", secretKey: "k".repeat(32), workerHostId: "h1",
        seccompProfileJson: JSON.stringify({ defaultAction: "SCMP_ACT_ERRNO", pad: "x".repeat(40_000) }), maxLifetimeMs: 60_000, chromiumNoSandbox: false,
      },
    });

    const id = await client.createAndStart(spec);
    expect(id).toBe("abc123");
    await client.listManaged("h1");
    await client.stopAndRemove(id);

    expect([...new Set(seen)].sort()).toEqual([...ALLOWED].sort());

    // The socket proxy refuses long request lines (414). The seccomp profile must travel in the body, never the URL.
    expect(createUrl.length).toBeLessThan(200);
    expect(new URL(createUrl, "http://x").searchParams.get("name")).toBe(spec.name);
    expect([...new URL(createUrl, "http://x").searchParams.keys()]).toEqual(["name"]);
    expect(JSON.parse(createBody)).toMatchObject({ Image: "applyos-runner:test", HostConfig: { SecurityOpt: expect.arrayContaining(["no-new-privileges"]) } });
  });
});
