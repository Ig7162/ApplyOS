import type { ContainerCreateOptions } from "dockerode";
import { deriveRunnerSecret, runnerHostName, RUNNER_CDP_GUARD_PORT, RUNNER_WEBSOCKIFY_PORT } from "@/lib/runner-secret";

export interface RunnerSpecConfig {
  image: string;
  network: string;
  secretKey: string;
  workerHostId: string;
  seccompProfileJson: string;
  maxLifetimeMs: number;
  chromiumNoSandbox: boolean;
  /** Where Chromium must send all traffic (e.g. http://egress-proxy:3128). Unset only in plain local dev. */
  egressProxy?: string | undefined;
  /** Extra hosts Chromium reaches directly, `;` separated. Dev only (the fixture site); empty in production. */
  proxyBypass?: string | undefined;
  now?: Date;
}

export const RUNNER_LABELS = {
  managed: "applyos.managed",
  appId: "applyos.app_id",
  attempt: "applyos.attempt",
  workerHost: "applyos.worker_host",
  deadline: "applyos.deadline",
} as const;

const GiB = 1024 ** 3;

/** Pure: everything security-relevant about a runner container lives here and is snapshot-tested. */
export function buildRunnerContainerSpec(p: { applicationId: string; attempt: number; cfg: RunnerSpecConfig }): ContainerCreateOptions {
  const { applicationId, attempt, cfg } = p;
  const name = runnerHostName(applicationId);
  const secret = deriveRunnerSecret(cfg.secretKey, applicationId, attempt);
  const now = cfg.now ?? new Date();
  const deadline = new Date(now.getTime() + cfg.maxLifetimeMs).toISOString();

  return {
    name,
    Hostname: name,
    Image: cfg.image,
    User: "10001:10001",
    Env: [
      `RUNNER_SECRET=${secret}`,
      `CDP_GUARD_SECRET=${secret}`,
      `RUNNER_MAX_SECONDS=${Math.floor(cfg.maxLifetimeMs / 1000)}`,
      `RUNNER_CHROMIUM_NO_SANDBOX=${cfg.chromiumNoSandbox ? "true" : "false"}`,
      ...(cfg.egressProxy ? [`RUNNER_EGRESS_PROXY=${cfg.egressProxy}`] : []),
      ...(cfg.egressProxy && cfg.proxyBypass ? [`RUNNER_PROXY_BYPASS=${cfg.proxyBypass}`] : []),
    ],
    Labels: {
      [RUNNER_LABELS.managed]: "true",
      [RUNNER_LABELS.appId]: applicationId,
      [RUNNER_LABELS.attempt]: String(attempt),
      [RUNNER_LABELS.workerHost]: cfg.workerHostId,
      [RUNNER_LABELS.deadline]: deadline,
    },
    // No ExposedPorts / PortBindings: nothing is published to the host.
    HostConfig: {
      NetworkMode: cfg.network,
      ReadonlyRootfs: true,
      Tmpfs: { "/tmp": "rw,nosuid,nodev,size=512m" },
      ShmSize: GiB,
      Memory: 2 * GiB,
      MemorySwap: 2 * GiB,
      NanoCpus: 1_500_000_000,
      PidsLimit: 512,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges", `seccomp=${cfg.seccompProfileJson}`],
      Init: true,
      AutoRemove: false,
      RestartPolicy: { Name: "no" },
    },
    NetworkingConfig: { EndpointsConfig: { [cfg.network]: {} } },
  };
}

export const runnerCdpUrl = (applicationId: string) => `ws://${runnerHostName(applicationId)}:${RUNNER_CDP_GUARD_PORT}/cdp`;
export const runnerHealthUrl = (applicationId: string) => `http://${runnerHostName(applicationId)}:${RUNNER_CDP_GUARD_PORT}/healthz`;
export { RUNNER_WEBSOCKIFY_PORT };
