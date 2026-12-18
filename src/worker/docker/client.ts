import Docker from "dockerode";
import type { ContainerCreateOptions } from "dockerode";
import { RUNNER_LABELS } from "./spec";

export interface ManagedContainer {
  id: string;
  name: string;
  appId: string | null;
  attempt: number | null;
  workerHost: string | null;
  deadline: Date | null;
  state: string;
}

export interface DockerClient {
  createAndStart(spec: ContainerCreateOptions): Promise<string>;
  waitHealthy(url: string, timeoutMs: number, signal?: AbortSignal): Promise<void>;
  stopAndRemove(containerId: string): Promise<void>;
  listManaged(workerHost: string): Promise<ManagedContainer[]>;
}

const is404 = (e: unknown) => (e as { statusCode?: number }).statusCode === 404;

export function createDockerClient(docker = new Docker()): DockerClient {
  return {
    async createAndStart(spec) {
      const container = await docker.createContainer(spec);
      await container.start();
      return container.id;
    },

    async waitHealthy(url, timeoutMs, signal) {
      const deadline = Date.now() + timeoutMs;
      let lastErr: unknown;
      while (Date.now() < deadline) {
        signal?.throwIfAborted();
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
          if (res.ok) return;
          lastErr = new Error(`healthz ${res.status}`);
        } catch (e) {
          lastErr = e;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error(`runner not healthy within ${timeoutMs}ms: ${String(lastErr)}`);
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
        if (!is404(e)) throw e;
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
        };
      });
    },
  };
}
