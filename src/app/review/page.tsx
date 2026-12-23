import Link from "next/link";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { ReviewLists } from "@/components/review/review-lists";
import { ReviewNotifier } from "@/components/review/review-notifier";
import { db } from "@/db";
import { getReviewQueue } from "@/db/review-queue";
import { listPrepared } from "@/db/prepared";
import { mergeBatch } from "@/domain/batch-review";
import { PreparedList } from "@/components/review/prepared-list";
import { verifySession } from "@/lib/session";

const small = "tap text-sm underline";

async function ReviewContent() {
  const { userId } = await verifySession();
  const queue = await getReviewQueue(db, userId);
  const prepared = await listPrepared(db, userId);
  const now = new Date();
  const batch = mergeBatch(queue.awaiting, prepared).length;
  const notify = queue.awaiting.map((a) => ({ key: `${a.id}:${a.waitingSince?.getTime() ?? 0}`, title: `${a.role} at ${a.company}` }));

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Review ({queue.awaiting.length + prepared.length})</h1>
        <nav className="flex flex-wrap gap-4">
          <Link href="/jobs" className={small}>Jobs</Link>
          <Link href="/applications" className={small}>Applications</Link>
          <Link href="/dashboard" className={small}>Dashboard</Link>
        </nav>
      </header>
      <AutoRefresh active intervalMs={10_000} />
      <ReviewNotifier items={notify} />
      {batch > 0 ? (
        <Link href="/review/batch" className="tap self-start rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white dark:bg-zinc-50 dark:text-black">
          Review all ({batch})
        </Link>
      ) : null}
      <PreparedList items={prepared} now={now} />
      <ReviewLists queue={queue} now={now} />
    </main>
  );
}

export default function ReviewPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ReviewContent />
    </Suspense>
  );
}
