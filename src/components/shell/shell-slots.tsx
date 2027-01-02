/** Server parts of the shell. Signed out, each renders nothing: they must never redirect from the root layout. */
import Link from "next/link";
import { DemoToggle } from "@/components/demo/demo-toggle";
import { db } from "@/db";
import { getDemoSettings } from "@/db/demo-mode";
import { countPreparedForUser } from "@/db/prepared";
import { countAwaitingReview } from "@/db/review-queue";
import { getAutoSubmitSettings } from "@/db/submissions";
import { isSubmitLocked } from "@/db/submit-lock";
import { getVacation } from "@/db/vacation";
import { isOpsAdmin } from "@/lib/ops-access";
import { parseStored, WORKER_STALE_MS, WORKER_STATUS_KEY, workerStatusSchema } from "@/lib/ops-protocol";
import { getRedis } from "@/lib/queue-server";
import { getSession } from "@/lib/session";

export async function NeedsYouBadge() {
  const session = await getSession();
  if (!session) return null;
  // Open right now, plus saved ones that wait for the user: the number in the review page's title.
  const [open, saved] = await Promise.all([countAwaitingReview(db, session.userId), countPreparedForUser(db, session.userId)]);
  const n = open + saved;
  if (n === 0) return null;
  return (
    <span className="font-mono text-xs font-medium text-warn-ink">
      {n}
      <span className="sr-only"> {n === 1 ? "application" : "applications"} waiting for you</span>
    </span>
  );
}

export async function SystemLink() {
  const session = await getSession();
  if (!session || !(await isOpsAdmin(db, session))) return null;
  return (
    <Link href="/system" className="flex min-h-11 items-center rounded-md px-2.5 text-[0.8125rem] text-muted hover:bg-inset hover:text-ink">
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
      <span className="rounded-full border border-warn-solid bg-warn px-2.5 py-0.5 text-xs font-medium text-warn-ink">Demo mode</span>
    </Link>
  );
}

/** Shown the whole time the submit lock is on, so a real application is never held back by a forgotten test round. */
export async function SubmitLockPill() {
  const session = await getSession();
  if (!session || !(await isSubmitLocked(db, session.userId))) return null;
  return (
    <Link href="/profile?tab=automation" className="inline-flex min-h-11 items-center">
      <span className="rounded-full border border-warn-solid bg-warn px-2.5 py-0.5 text-xs font-medium text-warn-ink">Submit locked</span>
    </Link>
  );
}

export async function VacationPill() {
  const session = await getSession();
  if (!session || !(await getVacation(db, session.userId)).on) return null;
  return (
    <Link href="/profile?tab=automation#vacation" className="inline-flex min-h-11 items-center">
      <span className="rounded-full border border-warn-solid bg-warn px-2.5 py-0.5 text-xs font-medium text-warn-ink">Vacation</span>
    </Link>
  );
}

export async function DemoMenuToggle() {
  const session = await getSession();
  if (!session) return null;
  const { on } = await getDemoSettings(db, session.userId);
  return <DemoToggle on={on} className="flex min-h-11 w-full items-center rounded-md px-2.5 text-left text-[0.8125rem] text-muted hover:bg-inset hover:text-ink" />;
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
  const [online, auto, locked] = await Promise.all([workerOnline(), getAutoSubmitSettings(db, session.userId), isSubmitLocked(db, session.userId)]);
  return (
    <div className="border-t border-line px-2 pt-3 text-xs leading-relaxed text-muted">
      <p className="flex items-center gap-2 text-ink">
        <span aria-hidden className={`h-2 w-2 rounded-full ${online ? "bg-success-solid" : online === false ? "bg-danger-solid" : "bg-control-off"}`} />
        {online === null ? "Server status unknown" : online ? "Server online" : "Automation offline"}
      </p>
      <p>{locked ? "Submit locked · nothing is sent" : auto.enabled ? `Auto-submit on · cap ${auto.dailyCap}/day` : "Auto-submit off"}</p>
    </div>
  );
}
