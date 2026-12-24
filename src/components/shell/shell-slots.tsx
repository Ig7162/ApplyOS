/** Server parts of the shell. Signed out, each renders nothing: they must never redirect from the root layout. */
import Link from "next/link";
import { DemoToggle } from "@/components/demo/demo-toggle";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { countPrepared } from "@/db/prepared";
import { countAwaitingReview } from "@/db/review-queue";
import { getAutoSubmitSettings } from "@/db/submissions";
import { isOpsAdmin } from "@/lib/ops-access";
import { parseStored, WORKER_STALE_MS, WORKER_STATUS_KEY, workerStatusSchema } from "@/lib/ops-protocol";
import { getRedis } from "@/lib/queue-server";
import { getSession } from "@/lib/session";

export async function NeedsYouBadge() {
  const session = await getSession();
  if (!session) return null;
  const [awaiting, prepared] = await Promise.all([countAwaitingReview(db, session.userId), countPrepared(db, session.userId)]);
  const n = awaiting + prepared;
  if (n === 0) return null;
  return (
    <span className="rounded-full bg-[#fbbf24] px-2 py-0.5 text-xs font-semibold text-[#422006]">
      {n}
      <span className="sr-only"> need you</span>
    </span>
  );
}

export async function SystemLink() {
  const session = await getSession();
  if (!session || !(await isOpsAdmin(db, session))) return null;
  return (
    <Link href="/system" className="flex min-h-11 items-center rounded-[10px] px-3 text-sm hover:bg-white/10">
      System
    </Link>
  );
}

/** Shown the whole time demo mode is on, so it is never forgotten in either direction. */
export async function DemoPill() {
  const session = await getSession();
  if (!session || !(await getDemoSettings(db, session.userId)).on) return null;
  return (
    <Link href="/profile?tab=automation#privacy" className="inline-flex min-h-11 items-center">
      <span className="rounded-full bg-[#fbbf24] px-2.5 py-1 text-xs font-semibold text-[#422006]">Demo mode</span>
    </Link>
  );
}

export async function DemoMenuToggle() {
  const session = await getSession();
  if (!session) return null;
  const { on } = await getDemoSettings(db, session.userId);
  return <DemoToggle on={on} className="flex min-h-11 w-full items-center rounded-[10px] px-3 text-left text-sm hover:bg-white/10" />;
}

/** Null when Redis cannot say within a second, so an outage never holds the page open. */
async function workerOnline(): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      getRedis().get(WORKER_STATUS_KEY),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), 1000);
      }),
    ]);
    const worker = parseStored(workerStatusSchema, raw);
    return worker !== null && Date.now() - worker.at < WORKER_STALE_MS;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function StatusChip() {
  const session = await getSession();
  if (!session) return null;
  const [online, auto] = await Promise.all([workerOnline(), getAutoSubmitSettings(db, session.userId)]);
  return (
    <div className="rounded-xl bg-white/10 p-3 text-[0.8125rem] leading-relaxed">
      <p className="flex items-center gap-2 font-medium text-white">
        <span aria-hidden className={`h-2 w-2 rounded-full ${online ? "bg-[#5eead4]" : online === false ? "bg-[#fca5a5]" : "bg-white/50"}`} />
        {online === null ? "Server status unknown" : online ? "Server online" : "Worker offline"}
      </p>
      <p>{auto.enabled ? `Auto-submit on · cap ${auto.dailyCap}/day` : "Auto-submit off"}</p>
    </div>
  );
}
