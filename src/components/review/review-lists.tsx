import Link from "next/link";
import type { QueueItem, ReviewItem, ReviewQueue } from "@/db/review-queue";
import { formatReportCounts } from "@/domain/fill-report";
import { formatWait } from "@/domain/wait-time";

const list = "flex flex-col divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800";
const muted = "text-sm text-zinc-600 dark:text-zinc-400";

const REASON: Readonly<Record<NonNullable<ReviewItem["reason"]>, string>> = {
  FINAL_REVIEW: "Ready for your review",
  UNKNOWN_FIELD: "Has questions for you",
  CAPTCHA: "CAPTCHA to solve",
  LOGIN_REQUIRED: "Sign-in needed",
};

const Name = ({ item }: { item: QueueItem }) => <span className="font-medium">{item.role} at {item.company}</span>;

export function ReviewLists({ queue, now }: { queue: ReviewQueue; now: Date }) {
  const { awaiting, running, queued } = queue;
  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-medium">Needs you ({awaiting.length})</h2>
        {awaiting.length === 0 ? (
          <p className={muted}>
            Nothing is waiting for you. Pick roles on the <Link href="/jobs" className="underline">Jobs</Link> page to queue more.
          </p>
        ) : (
          <ul className={list}>
            {awaiting.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="flex min-w-0 flex-col">
                  <Name item={a} />
                  <span className={muted}>{a.reason ? REASON[a.reason] : "Waiting"}{a.waitingSince ? ` · waiting ${formatWait(a.waitingSince, now)}` : ""}</span>
                  <span className="text-xs text-zinc-500">{a.counts ? formatReportCounts(a.counts) : "No fill report"}</span>
                </div>
                <Link href={`/applications/${a.id}/live`} className="tap rounded-md bg-zinc-900 px-3 py-2 text-center text-sm font-medium text-white max-sm:w-full max-sm:justify-center dark:bg-zinc-50 dark:text-black">Open</Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {running.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">Running ({running.length})</h2>
          <ul className={list}>
            {running.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 p-4">
                <Name item={r} />
                <Link href={`/applications/${r.id}/live`} className="tap text-sm underline">Watch</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {queued.length > 0 ? (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-medium">Queued ({queued.length})</h2>
          <ol className={list}>
            {queued.map((r, i) => (
              <li key={r.id} className="flex items-center gap-3 p-4">
                <span className="text-sm text-zinc-500">#{i + 1}</span>
                <Name item={r} />
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </>
  );
}
