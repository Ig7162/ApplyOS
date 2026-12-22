import { describe, expect, it } from "vitest";
import { decideReconcile, type ReconcileApp } from "./reconcile";
import type { ManagedContainer } from "../docker/client";

const now = new Date("2026-01-01T12:00:00Z");
const cfg = { humanWaitTimeoutMs: 30 * 60_000, graceMs: 120_000 };
const minutesAgo = (m: number) => new Date(now.getTime() - m * 60_000);

const app = (o: Partial<ReconcileApp> = {}): ReconcileApp => ({
  id: "a1", status: "RUNNING", attemptCount: 0, containerId: "c1", awaitingHumanSince: null,
  updatedAt: minutesAgo(10), hasHeartbeat: true, hasJob: true, ...o,
});
const ctr = (o: Partial<ManagedContainer> = {}): ManagedContainer => ({
  id: "c1", name: "applyos-run-a1", appId: "a1", attempt: 0, workerHost: "h", deadline: new Date(now.getTime() + 3_600_000), state: "running", ...o,
});

describe("decideReconcile", () => {
  it("does nothing for a healthy live run", () => {
    expect(decideReconcile([ctr()], [app()], now, cfg)).toEqual([]);
  });
  it("kills containers with no application, a finished application, a stale attempt, or past deadline", () => {
    expect(decideReconcile([ctr({ appId: "ghost" })], [], now, cfg)).toMatchObject([{ kind: "KILL_CONTAINER", reason: "no matching application" }]);
    expect(decideReconcile([ctr()], [app({ status: "SUBMITTED", containerId: null })], now, cfg)[0]).toMatchObject({ kind: "KILL_CONTAINER" });
    expect(decideReconcile([ctr({ attempt: 0 })], [app({ attemptCount: 1 })], now, cfg)[0]).toMatchObject({ reason: "stale attempt" });
    expect(decideReconcile([ctr({ deadline: minutesAgo(1) })], [app()], now, cfg)[0]).toMatchObject({ reason: "past deadline" });
    expect(decideReconcile([ctr({ state: "exited" })], [app()], now, cfg)[0]).toMatchObject({ reason: "container is exited" });
  });
  it("does not kill a container whose app has not recorded container_id yet", () => {
    expect(decideReconcile([ctr()], [app({ containerId: null })], now, cfg)).toEqual([]);
  });
  it("fails a live app with no heartbeat as WORKER_LOST and kills its container", () => {
    const out = decideReconcile([ctr()], [app({ hasHeartbeat: false })], now, cfg);
    expect(out).toEqual([
      { kind: "FAIL_APP", id: "a1", from: "RUNNING", attempt: 0, code: "WORKER_LOST", reason: expect.any(String) },
      { kind: "KILL_CONTAINER", containerId: "c1", reason: "worker lost" },
    ]);
  });
  it("respects the grace period for freshly updated apps", () => {
    expect(decideReconcile([], [app({ hasHeartbeat: false, updatedAt: minutesAgo(1) })], now, cfg)).toEqual([]);
  });
  it("fails a live app whose container vanished as RUNNER_LOST", () => {
    expect(decideReconcile([], [app()], now, cfg)).toMatchObject([{ kind: "FAIL_APP", code: "RUNNER_LOST" }]);
  });
  it("times out AWAITING_HUMAN past the limit plus grace", () => {
    const a = app({ status: "AWAITING_HUMAN", awaitingHumanSince: minutesAgo(33) });
    expect(decideReconcile([ctr()], [a], now, cfg)).toMatchObject([{ code: "HUMAN_TIMEOUT" }, { kind: "KILL_CONTAINER" }]);
    const b = app({ status: "AWAITING_HUMAN", awaitingHumanSince: minutesAgo(29) });
    expect(decideReconcile([ctr()], [b], now, cfg)).toEqual([]);
  });
  it("re-enqueues QUEUED apps that have no job", () => {
    expect(decideReconcile([], [app({ status: "QUEUED", containerId: null, hasJob: false, attemptCount: 2 })], now, cfg)).toEqual([
      { kind: "REENQUEUE", id: "a1", attempt: 2 },
    ]);
    expect(decideReconcile([], [app({ status: "QUEUED", containerId: null, hasJob: true })], now, cfg)).toEqual([]);
  });
  it("never removes the container of a healthy AWAITING_HUMAN run", () => {
    const waiting = app({ status: "AWAITING_HUMAN", awaitingHumanSince: minutesAgo(10), updatedAt: minutesAgo(10) });
    expect(decideReconcile([ctr()], [waiting], now, cfg)).toEqual([]);
  });
});
