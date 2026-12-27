import { FeatureCard } from "@/components/ui/feature-card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { buttonClass } from "@/components/ui/button";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ago, checkName, mergeChecks, verdict, type SystemCheck } from "@/domain/system-view";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { db } from "@/db";
import { countFormCopies } from "@/db/form-copies";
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

const list = "divide-y divide-line rounded-xl border border-line bg-card px-4 text-sm";

const SERVICE_FIX: Record<string, OpsFixAction> = {
  worker: "restart_worker",
  gateway: "restart_gateway",
  "egress-proxy": "restart_egress_proxy",
  "docker-proxy": "restart_docker_proxy",
  redis: "restart_redis",
  postgres: "restart_postgres",
};

type Row = SystemCheck<OpsFixAction>;

const LIGHT = { ok: "bg-bright", bad: "bg-danger-ink", unknown: "bg-control-off" } as const;
const STATE = { ok: "working", bad: "not working", unknown: "not checked" } as const;

function Light({ row, primary = false }: { row: Row; primary?: boolean }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${LIGHT[row.state]}`} role="img" aria-label={STATE[row.state]} />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{checkName(row.id)}</span>
        <span className="block text-muted">{row.summary}</span>
      </span>
      {row.fix && row.state !== "ok" ? (
        <form action={fixAction}>
          <input type="hidden" name="action" value={row.fix} />
          <button type="submit" className={buttonClass(primary ? "primary" : "secondary")}>Fix<span className="sr-only">: {checkName(row.id)}</span></button>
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
    formCopies: await countFormCopies(db, userId),
    now: now.getTime(),
    websiteStartedAt: now.getTime() - process.uptime() * 1000,
  };
}

async function SystemContent() {
  const session = await verifySession();
  if (!(await isOpsAdmin(db, session))) notFound();
  const { status, worker, update, toggle, stuck, events, formCopies, now, websiteStartedAt } = await load(session.userId);

  const checks: Row[] = [
    status
      ? { id: "Docker", state: status.docker ? "ok" : "bad", summary: status.docker ? "Working" : "Can't be reached. Open Docker Desktop." }
      : { id: "ops", state: "bad", summary: "Not reporting.", technical: "Start it once with: pnpm runtime:up" },
    ...(status?.services ?? []).map((s): Row => ({
      id: s.service,
      state: s.ok ? "ok" : "bad",
      summary: s.ok ? "Working" : s.degraded ? "Not working. Restarting it 3 times did not help." : "Not working",
      technical: `${s.service}: ${s.detail}`,
      ...(SERVICE_FIX[s.service] ? { fix: SERVICE_FIX[s.service] } : {}),
    })),
  ];
  const beating = worker !== null && now - worker.at < WORKER_STALE_MS;
  checks.push({
    id: "worker-heartbeat",
    state: beating ? "ok" : "bad",
    summary: beating ? "Working" : worker ? `Stopped responding ${ago(worker.at, now)}` : "Has not reported",
    ...(worker ? { technical: `heartbeat ${Math.round((now - worker.at) / 1000)}s ago, build ${worker.build}` } : {}),
    fix: "restart_worker",
  });
  if (status?.network) {
    checks.push({
      id: "job-site",
      state: status.network.ok ? "ok" : "bad",
      summary: status.network.ok ? "Working" : "Job sites can't be reached",
      technical: status.network.summary,
      fix: "restart_egress_proxy",
    });
  }
  checks.push({
    id: "Browser for runs",
    state: status?.runnerImage === true ? "ok" : status?.runnerImage === false ? "bad" : "unknown",
    summary: status?.runnerImage === false ? "Missing, so no run can start. See technical details." : status?.runnerImage ? "Ready" : "Not checked",
    ...(status?.runnerImage === false ? { technical: "Runner image missing: run pnpm runner:build" } : {}),
  });
  const providers = [
    ...Object.entries(worker?.providers ?? {}).filter(([, on]) => on).map(([name]) => name),
    ...(env.ANTHROPIC_API_KEY ? ["anthropic (outreach drafts)"] : []),
  ];
  checks.push({ id: "AI providers", state: providers.length > 0 ? "ok" : "unknown", summary: providers.join(", ") || "None set up" });
  checks.push({
    id: "Stuck runs",
    state: stuck === 0 ? "ok" : "bad",
    summary: stuck === 0 ? "None" : `${stuck} ${stuck === 1 ? "run is" : "runs are"} stuck`,
    fix: "requeue_stuck",
  });
  const rows = mergeChecks(checks);
  const attention = rows.filter((r) => r.state !== "ok");
  const fine = rows.filter((r) => r.state === "ok");
  const technical = rows.flatMap((r) => (r.technical ? [`${checkName(r.id)}: ${r.technical}`] : []));
  const lead = attention.find((r) => r.state === "bad" && r.fix)?.id;

  const autoOn = toggle ? toggle === "on" : (update?.enabled ?? false);
  const websiteRestart = update?.websiteRestartSince != null && update.websiteRestartSince > websiteStartedAt;

  return (
    <main className={pageClass}>
      <AutoRefresh active />
      <PageHeader
        title="System"
        subtitle={verdict(rows)}
        actions={
          <form action={runChecksAction}>
            <button type="submit" className={buttonClass("secondary")}>Run checks now</button>
          </form>
        }
      />
      {attention.length > 0 ? (
        <ul aria-label="Needs attention" className={list}>
          {attention.map((row) => <Light key={row.id} row={row} primary={row.id === lead} />)}
        </ul>
      ) : null}
      <details>
        <summary className="tap cursor-pointer py-2 text-sm font-medium text-link underline">{fine.length} {fine.length === 1 ? "check is" : "checks are"} fine</summary>
        <ul className={`${list} mt-2`}>
          {fine.map((row) => <Light key={row.id} row={row} />)}
        </ul>
      </details>
      {technical.length > 0 ? (
        <details className="text-sm">
          <summary className="tap cursor-pointer py-2 text-link underline">Technical details</summary>
          <ul className="mt-2 flex flex-col gap-1 break-words font-mono text-xs text-muted">
            {technical.map((line) => <li key={line}>{line}</li>)}
          </ul>
        </details>
      ) : null}

      {websiteRestart ? (
        <details className="text-sm">
          <summary className="tap cursor-pointer py-2 text-danger-ink underline">The website needs a restart to finish an update</summary>
          <p className="text-muted">Stop it, then run pnpm build && pnpm start.</p>
        </details>
      ) : null}
      {update?.manual ? <p className="text-sm text-danger-ink">An update needs a manual step: {update.manual}</p> : null}
      <FeatureCard
        collapsible
        title={`Auto-update: ${autoOn ? "on" : "off"}`}
        status={update?.lastCheckAt ? `Last checked ${ago(new Date(update.lastCheckAt).getTime(), now)}` : "Not checked yet"}
      >
        {update ? <p className="break-words text-sm text-muted">Version {update.commit?.slice(0, 7) ?? "unknown"}: {update.lastResult}</p> : null}
        <form action={setAutoUpdateAction}>
          <input type="hidden" name="value" value={autoOn ? "off" : "on"} />
          <button type="submit" className={buttonClass("secondary")}>Turn auto-update {autoOn ? "off" : "on"}</button>
        </form>
      </FeatureCard>

      <SelfImprovement />

      {formCopies > 0 ? (
        <a href="/api/system/form-copies" download className="tap py-2 text-sm text-link underline">
          Download saved form copies ({formCopies})
        </a>
      ) : null}

      <FeatureCard collapsible title="Recent activity" status={events.length === 0 ? "Nothing yet" : `${events.length} recent`}>
        {events.length === 0 ? null : (
          <ul className="divide-y divide-line text-sm">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-3 py-2">
                <time className="text-muted" dateTime={e.time.toISOString()}>{ago(e.time.getTime(), now)}</time>
                <span className="font-medium">{checkName(e.checkName)}</span>
                <span>{e.action}</span>
                <span className="text-muted">{e.result}</span>
              </li>
            ))}
          </ul>
        )}
      </FeatureCard>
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
