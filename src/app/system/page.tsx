import { cardClass } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { buttonClass } from "@/components/ui/button";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { db } from "@/db";
import { listRecentOpsEvents } from "@/db/ops-events";
import { listLongRunningIds } from "@/db/system-queries";
import { env } from "@/lib/env";
import { isOpsAdmin } from "@/lib/ops-access";
import {
  OPS_STATUS_KEY,
  opsStatusSchema,
  parseStored,
  UPDATE_STATUS_KEY,
  UPDATE_TOGGLE_KEY,
  updateStatusSchema,
  WORKER_STALE_MS,
  WORKER_STATUS_KEY,
  workerStatusSchema,
  type OpsFixAction,
} from "@/lib/ops-protocol";
import { getRedis } from "@/lib/queue-server";
import { heartbeatKey } from "@/lib/redis";
import { verifySession } from "@/lib/session";
import { fixAction, runChecksAction, setAutoUpdateAction } from "./actions";
import { SelfImprovement } from "./self-improvement";

const list = `${cardClass} flex flex-col divide-y divide-line !py-1 text-sm`;
const button = buttonClass("secondary");

const SERVICE_FIX: Record<string, OpsFixAction> = {
  worker: "restart_worker",
  gateway: "restart_gateway",
  "egress-proxy": "restart_egress_proxy",
  "docker-proxy": "restart_docker_proxy",
  redis: "restart_redis",
  postgres: "restart_postgres",
};

interface Row {
  name: string;
  state: "ok" | "bad" | "unknown";
  detail: string;
  fix?: OpsFixAction;
}

const LIGHT = { ok: "bg-bright", bad: "bg-danger-ink", unknown: "bg-control-off" } as const;

function Light({ row }: { row: Row }) {
  return (
    <li className="flex items-center gap-3 p-3">
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${LIGHT[row.state]}`} role="img" aria-label={row.state} />
      <span className="font-medium">{row.name}</span>
      <span className="flex-1 text-muted">{row.detail}</span>
      {row.fix && row.state !== "ok" ? (
        <form action={fixAction}>
          <input type="hidden" name="action" value={row.fix} />
          <button type="submit" className={button}>Fix</button>
        </form>
      ) : null}
    </li>
  );
}

async function load(userId: string) {
  const redis = getRedis();
  const [status, worker, update, toggle] = await Promise.all([
    redis.get(OPS_STATUS_KEY),
    redis.get(WORKER_STATUS_KEY),
    redis.get(UPDATE_STATUS_KEY),
    redis.get(UPDATE_TOGGLE_KEY),
  ]);
  const now = new Date();
  const longRunning = await listLongRunningIds(db, userId, new Date(now.getTime() - 5 * 60_000));
  const beats = await Promise.all(longRunning.map((id) => redis.exists(heartbeatKey(id))));
  return {
    status: parseStored(opsStatusSchema, status),
    worker: parseStored(workerStatusSchema, worker),
    update: parseStored(updateStatusSchema, update),
    toggle,
    stuck: beats.filter((b) => b === 0).length,
    events: await listRecentOpsEvents(db),
    now: now.getTime(),
    websiteStartedAt: now.getTime() - process.uptime() * 1000,
  };
}

async function SystemContent() {
  const session = await verifySession();
  if (!(await isOpsAdmin(db, session))) notFound();
  const { status, worker, update, toggle, stuck, events, now, websiteStartedAt } = await load(session.userId);

  const rows: Row[] = [
    status
      ? { name: "Docker", state: status.docker ? "ok" : "bad", detail: status.docker ? "reachable" : "unreachable: open Docker Desktop" }
      : { name: "Ops service", state: "bad", detail: "not reporting. Run once: pnpm runtime:up" },
    ...(status?.services ?? []).map((s): Row => ({
      name: s.service,
      state: s.ok ? "ok" : "bad",
      detail: s.degraded ? `${s.detail} (gave up after 3 restarts)` : s.detail,
      ...(SERVICE_FIX[s.service] ? { fix: SERVICE_FIX[s.service] } : {}),
    })),
  ];
  const beating = worker !== null && now - worker.at < WORKER_STALE_MS;
  rows.push({
    name: "Worker heartbeat",
    state: beating ? "ok" : "bad",
    detail: worker ? `${Math.round((now - worker.at) / 1000)}s ago, build ${worker.build}` : "none",
    fix: "restart_worker",
  });
  if (status?.network) rows.push({ name: "Job site reach", state: status.network.ok ? "ok" : "bad", detail: status.network.summary, fix: "restart_egress_proxy" });
  rows.push({
    name: "Runner image",
    state: status?.runnerImage === true ? "ok" : status?.runnerImage === false ? "bad" : "unknown",
    detail: status?.runnerImage === false ? "missing: run pnpm runner:build" : status?.runnerImage ? "present" : "unknown",
  });
  const providers = [
    ...Object.entries(worker?.providers ?? {}).filter(([, on]) => on).map(([name]) => name),
    ...(env.ANTHROPIC_API_KEY ? ["anthropic (outreach drafts)"] : []),
  ];
  rows.push({ name: "AI providers", state: providers.length > 0 ? "ok" : "unknown", detail: providers.join(", ") || "none configured" });
  rows.push({ name: "Stuck runs", state: stuck === 0 ? "ok" : "bad", detail: String(stuck), fix: "requeue_stuck" });

  const autoOn = toggle ? toggle === "on" : (update?.enabled ?? false);
  const websiteRestart = update?.websiteRestartSince != null && update.websiteRestartSince > websiteStartedAt;

  return (
    <main className={pageClass}>
      <AutoRefresh active />
      <PageHeader
        title="System"
        actions={
          <form action={runChecksAction}>
            <button type="submit" className={button}>Run checks now</button>
          </form>
        }
      />
      <ul className={list}>
        {rows.map((row) => <Light key={row.name} row={row} />)}
      </ul>

      <section aria-labelledby="update-title" className={`${cardClass} flex flex-col items-start gap-2 text-sm`}>
        <h2 id="update-title" className="font-semibold">Auto-update: {autoOn ? "on" : "off"}</h2>
        <p className="text-muted">
          {update
            ? `Last check ${update.lastCheckAt ? new Date(update.lastCheckAt).toLocaleString() : "never"}, commit ${update.commit?.slice(0, 7) ?? "unknown"}: ${update.lastResult}`
            : "No check yet."}
        </p>
        {websiteRestart ? <p className="text-danger-ink">Website restart needed: stop it, then run pnpm build && pnpm start.</p> : null}
        {update?.manual ? <p className="text-danger-ink">Needs a manual step: {update.manual}</p> : null}
        <form action={setAutoUpdateAction}>
          <input type="hidden" name="value" value={autoOn ? "off" : "on"} />
          <button type="submit" className={button}>Turn auto-update {autoOn ? "off" : "on"}</button>
        </form>
      </section>

      <SelfImprovement />

      <section aria-labelledby="events-title" className="flex flex-col gap-2">
        <h2 id="events-title" className="text-sm font-semibold">Recent activity</h2>
        {events.length === 0 ? <p className="text-sm text-muted">Nothing yet.</p> : (
          <ul className={list}>
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-3 p-2">
                <time className="text-muted" dateTime={e.time.toISOString()}>{e.time.toLocaleString()}</time>
                <span className="font-medium">{e.checkName}</span>
                <span>{e.action}</span>
                <span className="text-muted">{e.result}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

export default function SystemPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SystemContent />
    </Suspense>
  );
}
