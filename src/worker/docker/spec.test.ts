import { describe, expect, it } from "vitest";
import { buildRunnerContainerSpec, RUNNER_LABELS } from "./spec";

const cfg = {
  image: "applyos-runner:test", network: "applyos_runners", secretKey: "k".repeat(32), workerHostId: "h1",
  seccompProfileJson: "{}", maxLifetimeMs: 3_600_000, chromiumNoSandbox: false, now: new Date("2026-01-01T00:00:00Z"),
};
const spec = buildRunnerContainerSpec({ applicationId: "11111111-1111-1111-1111-111111111111", attempt: 2, cfg });

describe("runner container spec", () => {
  it("publishes no ports and joins only the runner network", () => {
    expect(spec.ExposedPorts).toBeUndefined();
    expect(spec.HostConfig?.PortBindings).toBeUndefined();
    expect(spec.HostConfig?.PublishAllPorts).toBeUndefined();
    expect(Object.keys(spec.NetworkingConfig?.EndpointsConfig ?? {})).toEqual(["applyos_runners"]);
  });
  it("is locked down", () => {
    const h = spec.HostConfig!;
    expect(spec.User).toBe("10001:10001");
    expect(h.ReadonlyRootfs).toBe(true);
    expect(h.CapDrop).toEqual(["ALL"]);
    expect(h.SecurityOpt).toContain("no-new-privileges");
    expect(h.Privileged).toBeUndefined();
    expect(h.Binds).toBeUndefined(); // no host mounts, never the Docker socket
    expect(h.Memory).toBe(h.MemorySwap);
    expect(h.PidsLimit).toBe(512);
    expect(h.Init).toBe(true);
  });
  it("labels the container for the reaper and derives distinct secrets per attempt", () => {
    expect(spec.Labels).toMatchObject({
      [RUNNER_LABELS.managed]: "true", [RUNNER_LABELS.attempt]: "2", [RUNNER_LABELS.workerHost]: "h1",
      [RUNNER_LABELS.deadline]: "2026-01-01T01:00:00.000Z",
    });
    const other = buildRunnerContainerSpec({ applicationId: "11111111-1111-1111-1111-111111111111", attempt: 3, cfg });
    expect(other.Env).not.toEqual(spec.Env);
    expect(spec.name).toBe("applyos-run-11111111-1111-1111-1111-111111111111");
  });
});
