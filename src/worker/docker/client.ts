import { isIPv4 } from "node:net";
import Docker from "dockerode";
import type { ContainerCreateOptions } from "dockerode";
import { RUNNER_LABELS } from "./spec";
import { demuxDockerLogs, sanitizeLogTail, UNKNOWN_DIAGNOSTICS, type RunnerDiagnostics } from "./diagnostics";

export type { RunnerDiagnostics };

export interface ManagedContainer {
  id: string;
  name: string;
  appId: string | null;
  attempt: number | null;
  workerHost: string | null;
  deadline: Date | null;
  state: string;
  /** "look" for a look-only form read (worker/xray/container.ts); absent for a run's runner. */
  kind?: string | null;
}

export interface DockerClient {
  /** `onCreated` fires once the container exists, before it is started, so callers can time create and start separately. */
  createAndStart(spec: ContainerCreateOptions, onCreated?: () => void): Promise<string>;
  /** `isAlive` is polled after each failed probe; when it resolves false the wait fails at once instead of burning the timeout. */
  waitHealthy(url: string, timeoutMs: number, signal?: AbortSignal, isAlive?: () => Promise<boolean>): Promise<void>;
  /** Container state plus a redacted log tail, for failure reports. Never throws: returns "unknown" diagnostics on any error. */
  inspectRunner(containerId: string): Promise<RunnerDiagnostics>;
  /** The container's IPv4 on `network` (from inspect), so callers need no DNS. Never throws: null when unavailable. */
  runnerAddress(containerId: string, network: string): Promise<string | null>;
  stopAndRemove(containerId: string): Promise<void>;
  /** Kills and removes at once. Already gone, or already being removed, counts as done. */
  forceRemove(containerId: string): Promise<void>;
  listManaged(workerHost: string): Promise<ManagedContainer[]>;
}

/** `TypeError: fetch failed` hides the real reason in `cause` (ECONNREFUSED, ENOTFOUND...). */
function describeError(e: unknown): string {
  const cause = e instanceof Error && e.cause instanceof Error ? e.cause : undefined;
  const code = cause ? (cause as { code?: unknown }).code : undefined;
  const detail = cause ? ` (cause: ${typeof code === "string" ? code : cause.message})` : "";
  return `${String(e)}${detail}`;
}

export const HEALTH_POLL_MS = 250;
export const HEALTH_PROBE_TIMEOUT_MS = 2000;

const is404 = (e: unknown) => (e as { statusCode?: number }).statusCode === 404;
/** 404 = already gone; 409 on DELETE = a removal is already in progress. */
const isRemoved = (e: unknown) => is404(e) || (e as { statusCode?: number }).statusCode === 409;

export function createDockerClient(docker = new Docker()): DockerClient {
  return {
    async createAndStart(spec, onCreated) {
      // dockerode turns the WHOLE options object into the URL's query string unless `_query` is given. The spec holds
      // the seccomp profile (tens of KB), which the socket proxy rejects as "414 URI Too Long". Only `name` is a query
      // parameter of /containers/create; everything else belongs in the body.
      const { name, ...body } = spec;
      const container = await docker.createContainer({ _query: name ? { name } : {}, _body: body } as unknown as ContainerCreateOptions);
      onCreated?.();
      try {
        await container.start();
      } catch (startError) {
        // The name is fixed per application, so a leaked container would make every retry fail with 409 "name in use"
        // and hide this error. Remove it, then surface the real start failure.
        try {
          await container.remove({ force: true });
        } catch (removeError) {
          if (!is404(removeError)) {
            // Keep the real start failure as the cause, but say the container may still exist so it is not a silent leak.
            throw new Error(`${String(startError)} (cleanup also failed; the reaper will collect the orphan: ${String(removeError)})`, {
              cause: startError,
            });
          }
        }
        throw startError;
      }
      return container.id;
    },

    async waitHealthy(url, timeoutMs, signal, isAlive) {
      const deadline = Date.now() + timeoutMs;
      let lastErr: unknown;
      // The first probe runs immediately; later ones every HEALTH_POLL_MS. Each probe is capped at HEALTH_PROBE_TIMEOUT_MS.
      while (Date.now() < deadline) {
        signal?.throwIfAborted();
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) });
          if (res.ok) return;
          lastErr = new Error(`healthz ${res.status}`);
        } catch (e) {
          lastErr = e;
        }
        if (isAlive && !(await isAlive())) {
          throw new Error(`runner container is not running (stopped before becoming healthy): ${describeError(lastErr)}`);
        }
        await new Promise((r) => setTimeout(r, HEALTH_POLL_MS));
      }
      throw new Error(`runner not healthy within ${timeoutMs}ms: ${describeError(lastErr)}`);
    },

    async inspectRunner(containerId) {
      try {
        const container = docker.getContainer(containerId);
        const info = await container.inspect();
        const logs = await container.logs({ stdout: true, stderr: true, tail: 40, follow: false });
        return {
          status: info.State.Status,
          exitCode: typeof info.State.ExitCode === "number" ? info.State.ExitCode : null,
          oomKilled: info.State.OOMKilled === true,
          logTail: sanitizeLogTail(demuxDockerLogs(logs)),
        };
      } catch {
        // Diagnostics are best effort and must never mask the original start failure. Nothing is logged: the error
        // text from the Docker API can echo request details.
        return { ...UNKNOWN_DIAGNOSTICS };
      }
    },

    async runnerAddress(containerId, network) {
      try {
        const info = await docker.getContainer(containerId).inspect();
        const ip = info.NetworkSettings?.Networks?.[network]?.IPAddress;
        return typeof ip === "string" && isIPv4(ip) ? ip : null;
      } catch {
        return null;
      }
    },

    async stopAndRemove(containerId) {
      const c = docker.getContainer(containerId);
      try {
        await c.stop({ t: 5 });
      } catch (e) {
        if (!is404(e) && (e as { statusCode?: number }).statusCode !== 304) throw e;
      }
      try {
        await c.remove({ force: true });
      } catch (e) {
        if (!isRemoved(e)) throw e;
      }
    },

    async forceRemove(containerId) {
      try {
        await docker.getContainer(containerId).remove({ force: true });
      } catch (e) {
        if (!isRemoved(e)) throw e;
      }
    },

    async listManaged(workerHost) {
      const list = await docker.listContainers({
        all: true,
        filters: { label: [`${RUNNER_LABELS.managed}=true`, `${RUNNER_LABELS.workerHost}=${workerHost}`] },
      });
      return list.map((c) => {
        const l = c.Labels ?? {};
        const attempt = l[RUNNER_LABELS.attempt];
        const deadline = l[RUNNER_LABELS.deadline];
        return {
          id: c.Id,
          name: (c.Names?.[0] ?? "").replace(/^\//, ""),
          appId: l[RUNNER_LABELS.appId] ?? null,
          attempt: attempt !== undefined ? Number(attempt) : null,
          workerHost: l[RUNNER_LABELS.workerHost] ?? null,
          deadline: deadline ? new Date(deadline) : null,
          state: c.State,
          ...(l["applyos.kind"] ? { kind: l["applyos.kind"] } : {}),
        };
      });
    },
  };
}
