import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import type { OpsStatus, WorkerStatus } from "@/lib/ops-protocol";
import type { ServiceContainer } from "./docker";
import { RestartBudget } from "./policy";
import { createOpsService, type OpsDeps } from "./service";

const MIN = 60_000;

function setup(containers: ServiceContainer[]) {
  const state = { now: 100 * MIN, containers, worker: null as WorkerStatus | null, image: true, internet: true };
  const restart = vi.fn<(id: string) => Promise<void>>(async () => {});
  const events: string[] = [];
  const statuses: OpsStatus[] = [];
  const deps: OpsDeps = {
    docker: { listServices: async () => state.containers, restart, imageExists: async () => state.image, logs: async () => "" },
    runnerImage: "applyos-runner:dev",
    now: () => state.now,
    workerStatus: async () => state.worker,
    internet: async () => state.internet,
    hostDns: async () => true,
    requeueStuck: vi.fn(async () => 0),
    record: async (e) => void events.push(`${e.check}|${e.action}|${e.result}`),
    publishStatus: async (s) => void statuses.push(s),
    log: pino({ level: "silent" }),
  };
  return { ops: createOpsService(deps), state, restart, events, statuses, deps };
}

const box = (service: string, health = "healthy", id = service): ServiceContainer => ({ id, service, state: "running", health, startedAt: 0 });
const beat = (at: number): WorkerStatus => ({ at, build: "b", providers: { groq: false, gemini: false, openrouter: false, ollama: false } });

describe("autoheal", () => {
  it("restarts after two unhealthy checks, at most three times, then gives up once", async () => {
    const { ops, state, restart, events } = setup([box("gateway", "unhealthy")]);
    await ops.healCycle();
    expect(restart).not.toHaveBeenCalled();
    for (let i = 0; i < 11; i++) {
      state.now += 30_000;
      await ops.healCycle();
    }
    expect(restart).toHaveBeenCalledTimes(3);
    expect(events.filter((e) => e.includes("give up"))).toHaveLength(1);
  });

  it("never touches containers that are not listed services", async () => {
    const { ops, restart } = setup([box("", "unhealthy", "runner"), box("ops", "unhealthy")]);
    await ops.healCycle();
    await ops.healCycle();
    expect(restart).not.toHaveBeenCalled();
  });

  it("leaves a stopped container alone", async () => {
    const { ops, restart } = setup([{ ...box("redis", "unhealthy"), state: "exited" }]);
    await ops.healCycle();
    await ops.healCycle();
    expect(restart).not.toHaveBeenCalled();
  });
});

describe("fix loop", () => {
  it("restarts an unreachable egress proxy once per 10 minutes, and not while offline", async () => {
    const { ops, state, restart } = setup([box("egress-proxy", "unhealthy")]);
    state.internet = false;
    await ops.fixCycle();
    expect(restart).not.toHaveBeenCalled();
    state.internet = true;
    for (let i = 0; i < 10; i++) {
      await ops.fixCycle();
      state.now += MIN;
    }
    expect(restart).toHaveBeenCalledTimes(1);
    await ops.fixCycle();
    expect(restart).toHaveBeenCalledTimes(2);
  });

  it("restarts the worker only when its heartbeat is stale twice in a row", async () => {
    const { ops, state, restart } = setup([box("worker")]);
    state.worker = beat(state.now);
    await ops.fixCycle();
    state.now += 2 * MIN;
    await ops.fixCycle();
    expect(restart).not.toHaveBeenCalled();
    await ops.fixCycle();
    expect(restart).toHaveBeenCalledWith("worker");
  });

  it("gives a booting worker time", async () => {
    const { ops, restart } = setup([{ ...box("worker"), startedAt: 99 * MIN }]);
    await ops.fixCycle();
    await ops.fixCycle();
    expect(restart).not.toHaveBeenCalled();
  });

  it("alerts once for a missing runner image and publishes status", async () => {
    const { ops, state, events, statuses } = setup([box("redis")]);
    state.image = false;
    await ops.fixCycle();
    await ops.fixCycle();
    expect(events.filter((e) => e.startsWith("runner image"))).toHaveLength(1);
    expect(statuses[0]).toMatchObject({ docker: true, runnerImage: false });
    expect(statuses[0]?.services.find((s) => s.service === "worker")).toMatchObject({ ok: false, detail: "not created" });
  });

  it("publishes Docker as down instead of throwing", async () => {
    const { ops, statuses, deps } = setup([]);
    deps.docker.listServices = async () => {
      throw new Error("ECONNREFUSED");
    };
    await ops.fixCycle();
    expect(statuses[0]).toMatchObject({ docker: false });
  });
});

describe("manual actions", () => {
  it("restarts the named service, not twice within 30 s", async () => {
    const { ops, restart } = setup([box("gateway")]);
    await ops.runAction("restart_gateway");
    await ops.runAction("restart_gateway");
    expect(restart).toHaveBeenCalledTimes(1);
  });
});

describe("worker logs", () => {
  const id = "3f1c2b9a-1111-4222-8333-944445555666";

  it("returns this application's lines from the running worker, over the last 6 hours", async () => {
    const { ops, state, deps } = setup([{ ...box("worker", "", "old"), state: "exited" }, box("worker", "healthy", "live")]);
    const logs = vi.fn(async () => `${JSON.stringify({ applicationId: id, msg: "run.start" })}\n`);
    deps.docker.logs = logs;
    const reply = await ops.workerLogs(id);
    expect(reply.error).toBeUndefined();
    expect(reply.lines).toEqual(["run.start"]);
    expect(logs).toHaveBeenCalledWith("live", 5000, state.now / 1000 - 6 * 60 * 60);
  });

  it("answers NO_WORKER when there is none", async () => {
    const { ops } = setup([box("gateway")]);
    expect(await ops.workerLogs(id)).toEqual({ lines: [], error: "NO_WORKER" });
  });

  it("replies with a code instead of throwing, and logs no secrets", async () => {
    const written: string[] = [];
    const { deps } = setup([box("worker")]);
    deps.log = pino({}, { write: (line: string) => void written.push(line) });
    const secret = "a1b2c3d4".repeat(8);
    deps.docker.logs = async () => {
      throw Object.assign(new Error(`(HTTP code 403) unexpected - ${secret} ${"x ".repeat(300)}`), { statusCode: 403 });
    };
    const ops = createOpsService(deps);
    expect(await ops.workerLogs(id)).toEqual({ lines: [], error: "DOCKER_LOGS_FAILED_403" });
    const entry = JSON.parse(written[0] ?? "{}") as { statusCode: number; errMessage: string };
    expect(entry.statusCode).toBe(403);
    expect(entry.errMessage.length).toBeLessThanOrEqual(200);
    expect(written.join("")).not.toContain(secret);

    deps.docker.listServices = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await ops.workerLogs(id)).toEqual({ lines: [], error: "DOCKER_LIST_FAILED" });
  });
});

describe("RestartBudget", () => {
  it("stays degraded until recovered", () => {
    const b = new RestartBudget();
    expect([1, 2, 3, 4, 5].map((t) => b.take("x", t))).toEqual(["restart", "restart", "restart", "newly_degraded", "degraded"]);
    b.recovered("x");
    expect(b.take("x", 20 * MIN)).toBe("restart");
  });
});
