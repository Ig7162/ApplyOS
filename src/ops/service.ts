/** The two check loops and the fixed actions. All I/O comes in through `OpsDeps`, so this is tested with fakes. */
import type { Logger } from "pino";
import { diagnoseNetwork, serviceStatus, type ComposePsRow } from "@/lib/doctor";
import { filterLogLines, sanitizeLine } from "@/lib/diagnostics-bundle";
import { WORKER_STALE_MS, type OpsFixAction, type OpsLogsReply, type OpsStatus, type WorkerStatus } from "@/lib/ops-protocol";
import { redactSecrets } from "@/worker/docker/diagnostics";
import type { OpsDocker, ServiceContainer } from "./docker";
import {
  EGRESS_RESTART_EVERY_MS,
  HEALABLE_SERVICES,
  MANUAL_RESTART_EVERY_MS,
  RestartBudget,
  UNHEALTHY_CHECKS,
  WORKER_BOOT_GRACE_MS,
  type HealableService,
} from "./policy";

export interface OpsDeps {
  docker: OpsDocker;
  runnerImage: string;
  now(): number;
  workerStatus(): Promise<WorkerStatus | null>;
  /** TCP to a public address works (no point restarting the proxy while offline). */
  internet(): Promise<boolean>;
  hostDns(): Promise<boolean>;
  /** Re-queues runs stuck RUNNING with no live container; returns how many. */
  requeueStuck(): Promise<number>;
  record(event: { check: string; action: string; result: string }): Promise<void>;
  publishStatus(status: OpsStatus): Promise<void>;
  log: Logger;
}

const RESTART_ACTIONS: Record<Exclude<OpsFixAction, "requeue_stuck">, HealableService> = {
  restart_worker: "worker",
  restart_gateway: "gateway",
  restart_egress_proxy: "egress-proxy",
  restart_docker_proxy: "docker-proxy",
  restart_redis: "redis",
  restart_postgres: "postgres",
};

const isHealable = (s: string): s is HealableService => (HEALABLE_SERVICES as readonly string[]).includes(s);
const errName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

const WORKER_LOG_TAIL = 5000;
const WORKER_LOG_WINDOW_S = 6 * 60 * 60;

/** What may be logged about a failed Docker call: no tokens, at most 200 characters of the message. */
function errDetail(e: unknown) {
  const statusCode = (e as { statusCode?: unknown } | null)?.statusCode;
  const message = e instanceof Error ? redactSecrets(e.message) : "";
  return {
    errName: errName(e),
    ...(typeof statusCode === "number" ? { statusCode } : {}),
    errMessage: message ? (sanitizeLine(message)?.slice(0, 200) ?? "[removed: looked sensitive]") : "",
  };
}

export function createOpsService(d: OpsDeps) {
  const budget = new RestartBudget();
  const manual = new RestartBudget();
  const unhealthySeen = new Map<string, number>();
  let staleSeen = 0;
  let imageWasMissing = false;
  let dockerWasDown = false;

  async function event(check: string, action: string, result: string) {
    d.log.info({ check, action, result }, "ops.action");
    // The database may be the thing that is down: the log line above is then the only record.
    await d.record({ check, action, result }).catch((e: unknown) => d.log.warn({ errName: errName(e) }, "ops.event_not_saved"));
  }

  async function list(): Promise<ServiceContainer[] | null> {
    try {
      const services = await d.docker.listServices();
      if (dockerWasDown) await event("docker", "none", "reachable again");
      dockerWasDown = false;
      return services;
    } catch (e) {
      d.log.warn({ errName: errName(e) }, "ops.docker_unreachable");
      if (!dockerWasDown) await event("docker", "none", "unreachable");
      dockerWasDown = true;
      return null;
    }
  }

  async function restart(check: string, c: ServiceContainer) {
    try {
      await d.docker.restart(c.id);
      await event(check, `restart ${c.service}`, "ok");
    } catch (e) {
      await event(check, `restart ${c.service}`, `failed (${errName(e)})`);
    }
  }

  async function budgeted(check: string, c: ServiceContainer, minGapMs = 0) {
    const decision = budget.take(c.service, d.now(), minGapMs);
    if (decision === "restart") await restart(check, c);
    else if (decision === "newly_degraded") await event(check, `give up on ${c.service}`, "degraded: restarted 3 times in 15 min");
  }

  /** Every 30 s: restart what Docker has called unhealthy twice in a row. The egress proxy has its own rule below. */
  async function healCycle() {
    const services = await list();
    if (!services) return;
    for (const c of services) {
      if (!isHealable(c.service)) continue;
      if (c.health === "healthy") budget.recovered(c.service);
      if (c.state !== "running" || c.health !== "unhealthy") {
        unhealthySeen.delete(c.id);
        continue;
      }
      const seen = (unhealthySeen.get(c.id) ?? 0) + 1;
      unhealthySeen.set(c.id, seen);
      if (seen < UNHEALTHY_CHECKS || c.service === "egress-proxy") continue;
      unhealthySeen.delete(c.id);
      await budgeted("healthcheck", c);
    }
  }

  async function requeue(check: string) {
    try {
      const n = await d.requeueStuck();
      if (n > 0) await event(check, "requeue stuck runs", `${n} recovered`);
    } catch (e) {
      await event(check, "requeue stuck runs", `failed (${errName(e)})`);
    }
  }

  /** Every 60 s: the problems a healthcheck alone does not fix, then a status snapshot for /system. */
  async function fixCycle() {
    const services = await list();
    const now = d.now();
    if (!services) {
      await d.publishStatus({ at: now, docker: false, services: [], network: null, runnerImage: null });
      return;
    }
    const byName = new Map(services.map((s) => [s.service, s]));

    const egress = byName.get("egress-proxy");
    let network: OpsStatus["network"] = null;
    if (egress) {
      const [internet, hostDns] = await Promise.all([d.internet(), d.hostDns()]);
      // The proxy's healthcheck is a real CONNECT to job-boards.greenhouse.io, so its health IS the reach test.
      const proxyEgress = egress.state === "running" && egress.health === "healthy";
      const diagnosis = diagnoseNetwork({ internet, hostDns, proxyEgress });
      network = { ok: diagnosis.ok, summary: diagnosis.summary };
      if (internet && egress.state === "running" && egress.health === "unhealthy") {
        await budgeted("egress", egress, EGRESS_RESTART_EVERY_MS);
      }
    }

    const worker = byName.get("worker");
    if (worker && worker.state === "running" && now - worker.startedAt > WORKER_BOOT_GRACE_MS) {
      const status = await d.workerStatus();
      staleSeen = !status || now - status.at > WORKER_STALE_MS ? staleSeen + 1 : 0;
      // Twice in a row: after the computer wakes, every heartbeat looks old for a few seconds.
      if (staleSeen >= 2) {
        staleSeen = 0;
        await budgeted("worker heartbeat", worker);
      }
    } else {
      staleSeen = 0;
    }

    let runnerImage: boolean | null = null;
    try {
      runnerImage = await d.docker.imageExists(d.runnerImage);
      if (!runnerImage && !imageWasMissing) {
        d.log.error({ image: d.runnerImage }, "ops.runner_image_missing: run `pnpm runner:build`");
        await event("runner image", "none (run pnpm runner:build)", "missing");
      }
      imageWasMissing = !runnerImage;
    } catch (e) {
      d.log.warn({ errName: errName(e) }, "ops.image_check_failed");
    }

    await requeue("stuck runs");

    const rows: ComposePsRow[] = services.map((s) => ({ Service: s.service, State: s.state, Health: s.health }));
    const expected = ["postgres", "redis", "docker-proxy", "egress-proxy", "worker", "gateway"];
    await d.publishStatus({
      at: now,
      docker: true,
      network,
      runnerImage,
      services: expected.map((service) => {
        const st = serviceStatus(rows, service);
        return { service, ok: st.ok, detail: st.ok ? "up" : st.reason, degraded: budget.isDegraded(service) };
      }),
    });
  }

  /** A button on /system (or the updater). Only the fixed list reaches here. */
  async function runAction(action: OpsFixAction, check = "manual") {
    if (action === "requeue_stuck") return requeue(check);
    const service = RESTART_ACTIONS[action];
    const c = (await list())?.find((s) => s.service === service);
    if (!c) return event(check, `restart ${service}`, "not found");
    if (manual.take(service, d.now(), MANUAL_RESTART_EVERY_MS, Number.POSITIVE_INFINITY) !== "restart") {
      return event(check, `restart ${service}`, "skipped: just restarted");
    }
    budget.recovered(service);
    await restart(check, c);
  }

  /** This application's lines from the worker log, already sanitized. Never throws: a failure becomes an `error` code. */
  async function workerLogs(applicationId: string): Promise<OpsLogsReply> {
    let failed = "DOCKER_LIST_FAILED";
    try {
      const workers = (await d.docker.listServices()).filter((s) => s.service === "worker");
      // A stopped one-off (`compose run worker`) carries the same label: prefer the running one.
      const worker = workers.find((s) => s.state === "running") ?? workers[0];
      if (!worker) return { lines: [], error: "NO_WORKER" };
      failed = "DOCKER_LOGS_FAILED";
      const since = Math.floor(d.now() / 1000) - WORKER_LOG_WINDOW_S;
      return { lines: filterLogLines(await d.docker.logs(worker.id, WORKER_LOG_TAIL, since), applicationId) };
    } catch (e) {
      const detail = errDetail(e);
      d.log.warn(detail, "ops.logs_failed");
      return { lines: [], error: detail.statusCode === undefined ? failed : `${failed}_${detail.statusCode}` };
    }
  }

  return { healCycle, fixCycle, runAction, workerLogs };
}
