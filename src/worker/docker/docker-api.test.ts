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
/** When true the fake daemon answers the start call with a 500. */
let failStart = false;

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
    if (failStart && req.method === "POST" && path === "/containers/abc123/start") {
      res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ message: "start exploded" }));
    } else if (req.method === "POST" && path === "/containers/create") {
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

const testSpec = () =>
  buildRunnerContainerSpec({
    applicationId: "11111111-1111-1111-1111-111111111111",
    attempt: 1,
    cfg: {
      image: "applyos-runner:test", network: "applyos_runners", secretKey: "k".repeat(32), workerHostId: "h1",
      seccompProfileJson: JSON.stringify({ defaultAction: "SCMP_ACT_ERRNO", pad: "x".repeat(40_000) }), maxLifetimeMs: 60_000, chromiumNoSandbox: false,
    },
  });

describe("docker client through DOCKER_HOST", () => {
  it("reaches a TCP Docker endpoint and only uses calls the socket proxy allows", async () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    vi.stubEnv("DOCKER_HOST", `tcp://127.0.0.1:${address.port}`);

    const client = createDockerClient(new Docker());
    const spec = testSpec();

    const onCreated = vi.fn();
    const id = await client.createAndStart(spec, onCreated);
    expect(id).toBe("abc123");
    expect(onCreated).toHaveBeenCalledTimes(1);
    await client.listManaged("h1");
    await client.stopAndRemove(id);

    expect([...new Set(seen)].sort()).toEqual([...ALLOWED].sort());

    // The socket proxy refuses long request lines (414). The seccomp profile must travel in the body, never the URL.
    expect(createUrl.length).toBeLessThan(200);
    expect(new URL(createUrl, "http://x").searchParams.get("name")).toBe(spec.name);
    expect([...new URL(createUrl, "http://x").searchParams.keys()]).toEqual(["name"]);
    expect(JSON.parse(createBody)).toMatchObject({ Image: "applyos-runner:test", HostConfig: { SecurityOpt: expect.arrayContaining(["no-new-privileges"]) } });
  });

  it("removes the created container when start fails and rethrows the start error", async () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    vi.stubEnv("DOCKER_HOST", `tcp://127.0.0.1:${address.port}`);
    seen.length = 0;
    failStart = true;
    try {
      const client = createDockerClient(new Docker());
      await expect(client.createAndStart(testSpec())).rejects.toMatchObject({ statusCode: 500, message: expect.stringContaining("start exploded") });
    } finally {
      failStart = false;
    }
    expect(seen).toContain("DELETE /containers/abc123");
  });

  it("reports a failed cleanup instead of swallowing it, keeping the start error as the cause", async () => {
    const startError = Object.assign(new Error("start exploded"), { statusCode: 500 });
    const container = {
      id: "abc123",
      start: vi.fn().mockRejectedValue(startError),
      remove: vi.fn().mockRejectedValue(Object.assign(new Error("remove exploded"), { statusCode: 500 })),
    };
    const fake = { createContainer: vi.fn().mockResolvedValue(container) } as unknown as Docker;
    const client = createDockerClient(fake);
    const err: unknown = await client.createAndStart(testSpec()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("start exploded");
    expect((err as Error).message).toContain("cleanup also failed");
    expect((err as Error).cause).toBe(startError);
  });

  it("treats a 404 on cleanup as already gone and rethrows the start error unchanged", async () => {
    const startError = Object.assign(new Error("start exploded"), { statusCode: 500 });
    const container = {
      id: "abc123",
      start: vi.fn().mockRejectedValue(startError),
      remove: vi.fn().mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 404 })),
    };
    const fake = { createContainer: vi.fn().mockResolvedValue(container) } as unknown as Docker;
    await expect(createDockerClient(fake).createAndStart(testSpec())).rejects.toBe(startError);
  });
});
