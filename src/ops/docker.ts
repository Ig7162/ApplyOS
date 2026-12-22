/** The only Docker calls ops makes: list, inspect, logs, restart, image inspect (see ops-docker-proxy in docker-compose.yml). */
import { hostname } from "node:os";
import Docker from "dockerode";
import { demuxDockerLogs } from "@/worker/docker/diagnostics";

const PROJECT_LABEL = "com.docker.compose.project";
const SERVICE_LABEL = "com.docker.compose.service";

export interface ServiceContainer {
  id: string;
  service: string;
  state: string;
  /** "" when the container has no healthcheck. */
  health: string;
  startedAt: number;
}

export interface OpsDocker {
  /** Containers of this compose project only. Throws when Docker is unreachable. */
  listServices(): Promise<ServiceContainer[]>;
  restart(containerId: string): Promise<void>;
  imageExists(name: string): Promise<boolean>;
  logs(containerId: string, tail: number): Promise<string>;
}

export function createOpsDocker(docker = new Docker(), selfId = hostname()): OpsDocker {
  let project: string | null = null;
  async function ownProject(): Promise<string> {
    // Ops runs in the project it heals, so it asks Docker who it is. Unknown = restart nothing (fail closed).
    project ??= (await docker.getContainer(selfId).inspect()).Config.Labels[PROJECT_LABEL] ?? null;
    if (!project) throw new Error("ops is not running as a compose service; no project to watch");
    return project;
  }
  return {
    async listServices() {
      const name = await ownProject();
      const list = await docker.listContainers({ all: true, filters: { label: [`${PROJECT_LABEL}=${name}`] } });
      return Promise.all(
        list.map(async (c) => {
          const info = await docker.getContainer(c.Id).inspect(); // holds env values: never log it
          return {
            id: c.Id,
            service: c.Labels[SERVICE_LABEL] ?? "",
            state: info.State.Status,
            health: info.State.Health?.Status ?? "",
            startedAt: Date.parse(info.State.StartedAt) || 0,
          };
        }),
      );
    },
    async restart(containerId) {
      await docker.getContainer(containerId).restart({ t: 20 });
    },
    async imageExists(name) {
      try {
        await docker.getImage(name).inspect();
        return true;
      } catch (e) {
        if ((e as { statusCode?: number }).statusCode === 404) return false;
        throw e;
      }
    },
    async logs(containerId, tail) {
      const buf = await docker.getContainer(containerId).logs({ stdout: true, stderr: true, tail, follow: false });
      return demuxDockerLogs(buf);
    },
  };
}
