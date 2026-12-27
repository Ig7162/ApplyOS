import { inArray } from "drizzle-orm";
import { applications } from "@/db/schema";
import type { Db } from "@/db/application-transitions";
import type { DockerClient } from "../docker/client";
import type { WorkerEnv } from "../env";

/** How long a job that found no free slot waits before it looks again. Waiting this way uses up no BullMQ attempt. */
export const CAPACITY_RECHECK_MS = 15_000;

/**
 * Jobs waiting for capacity sleep, and the first to wake takes the free runner, so BullMQ priority alone does not order
 * them. The more urgent ones (closing soon) look again a little sooner: a preference, not a guarantee.
 */
export const capacityRecheckMs = (priority: number | undefined): number =>
  priority !== undefined && priority >= 2 && priority < 6 ? CAPACITY_RECHECK_MS - (6 - priority) * 2_000 : CAPACITY_RECHECK_MS;

export interface CapacityDeps {
  db: Db;
  docker: Pick<DockerClient, "listManaged">;
  env: Pick<WorkerEnv, "MAX_ACTIVE_RUNS" | "MAX_RUNNERS" | "WORKER_HOST_ID">;
}

/**
 * Whether one more QUEUED application may start: fewer than MAX_ACTIVE_RUNS are RUNNING (runs waiting for the human do
 * not count), and fewer than MAX_RUNNERS runners are live. A live runner is a RUNNING or AWAITING_HUMAN application (a
 * fresh claim has no container yet) or any other running container (one still being torn down, or an orphan).
 */
export async function hasFreeSlot(d: CapacityDeps): Promise<boolean> {
  return (await slots(d)).free;
}

/** `spare` counts live runners only (MAX_RUNNERS): what a form read, which is not a run, would need. */
export async function slots(d: CapacityDeps): Promise<{ free: boolean; spare: number }> {
  const live = await d.db
    .select({ id: applications.id, status: applications.status })
    .from(applications)
    .where(inArray(applications.status, ["RUNNING", "AWAITING_HUMAN"]));
  const active = live.filter((a) => a.status === "RUNNING").length >= d.env.MAX_ACTIVE_RUNS;
  const ids = new Set(live.map((a) => a.id));
  const others = (await d.docker.listManaged(d.env.WORKER_HOST_ID)).filter((c) => c.state === "running" && !(c.appId && ids.has(c.appId)));
  const spare = Math.max(0, d.env.MAX_RUNNERS - ids.size - others.length);
  return { free: !active && spare > 0, spare };
}

let lastClaim: Promise<unknown> = Promise.resolve();

/**
 * Checks for a free slot and claims it as one step, so jobs picked up together cannot all take the last one. Serialized
 * within this worker process only. `mayGo` is asked in the same step, with a slot in hand, so whoever has to stand aside
 * (domain/look-turns.ts) does so without a race. Returns false, without calling `claim`, when there is no slot or
 * `mayGo` says no.
 */
export function claimIfFree(d: CapacityDeps, claim: () => Promise<unknown>, mayGo?: (spare: number) => Promise<boolean>, full?: () => void): Promise<boolean> {
  const next = lastClaim.then(async () => {
    const { free, spare } = await slots(d);
    if (!free) full?.();
    if (!free || (mayGo && !(await mayGo(spare)))) return false;
    await claim();
    return true;
  });
  lastClaim = next.catch(() => {});
  return next;
}
