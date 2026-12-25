/**
 * The container of one look-only form read: the runner's shape (no ports, read-only rootfs, egress proxy), its own name,
 * secret and labels. It carries NO application id label, so the live view, capacity and the reaper never take it for a
 * run; capacity still counts it as a running container.
 */
import type { ContainerCreateOptions } from "dockerode";
import { deriveRunnerSecret } from "@/lib/runner-secret";
import { buildRunnerContainerSpec, RUNNER_LABELS, type RunnerSpecConfig } from "../docker/spec";

export const LOOK_KIND_LABEL = "applyos.kind";
/** Hard limit on the container's life; the read itself is capped much sooner. */
export const LOOK_LIFETIME_MS = 3 * 60_000;

const lookId = (applicationId: string) => `look-${applicationId}`;

export const lookContainerName = (applicationId: string) => `applyos-look-${applicationId}`;

export function buildLookContainerSpec(applicationId: string, cfg: Omit<RunnerSpecConfig, "maxLifetimeMs">): { spec: ContainerCreateOptions; secret: string } {
  const base = buildRunnerContainerSpec({ applicationId: lookId(applicationId), attempt: 0, cfg: { ...cfg, maxLifetimeMs: LOOK_LIFETIME_MS } });
  const labels: Record<string, string> = { ...base.Labels, [LOOK_KIND_LABEL]: "look" };
  delete labels[RUNNER_LABELS.appId];
  delete labels[RUNNER_LABELS.attempt];
  const name = lookContainerName(applicationId);
  return { spec: { ...base, name, Hostname: name, Labels: labels }, secret: deriveRunnerSecret(cfg.secretKey, lookId(applicationId), 0) };
}
