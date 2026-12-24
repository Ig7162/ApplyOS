import Link from "next/link";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { FreshMatches } from "@/components/review/fresh-matches";
import { HandoffGroupsSection } from "@/components/review/handoff-groups-section";
import { HandoffKillerCard } from "@/components/review/handoff-killer-card";
import { PreparedList } from "@/components/review/prepared-list";
import { ReviewLists } from "@/components/review/review-lists";
import { ReviewNotifier } from "@/components/review/review-notifier";
import { Today } from "@/components/review/today";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import { WorkdayCard } from "@/components/workday/workday-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getFitProfile, getJobCriteria, listJobMatches } from "@/db/jobs";
import { listPrepared } from "@/db/prepared";
import { countSubmittedSince, getReviewCardDetails, getReviewQueue } from "@/db/review-queue";
import { getPreparedWorkdayPrompt, getWorkdayPrompt } from "@/db/workday-accounts";
import { loadForecasts } from "@/db/question-forecast";
import { UpcomingQuestions } from "@/components/live/upcoming-questions";
import { reportKeyring } from "@/lib/report-keyring";
import { mergeBatch } from "@/domain/batch-review";
import { FRESH_WINDOW_MS, freshnessOf, postedLabel } from "@/domain/freshness";
import { scoreFit } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { verifySession } from "@/lib/session";
import { usableVaultKeyring } from "@/lib/workday-crypto";

const WEEK_MS = 7 * 24 * 60 * 60_000;

/** The three best-fitting matches from the last day, scored the way /jobs scores them. */
async function freshMatches(userId: string, now: Date) {
  const [matches, criteria, profile] = await Promise.all([
    listJobMatches(db, userId, ["NEW", "SAVED"], 100, { freshSince: new Date(now.getTime() - FRESH_WINDOW_MS), newestFirst: true }),
    getJobCriteria(db, userId),
    getFitProfile(db, userId, now),
  ]);
  return matches
    .map((m) => {
      const signals = jobSignalsSchema.safeParse(m.signals);
      return {
        id: m.matchId,
        title: m.title,
        meta: [m.company, m.location, postedLabel(freshnessOf(m, now), now)].filter(Boolean).join(" · "),
        score: scoreFit({ ...m, signals: signals.success ? signals.data : null }, criteria, profile).score,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
}

async function ReviewContent() {
  const { userId } = await verifySession();
  const demo = await loadDemo(db, userId);
  const queue = demo.mask(await getReviewQueue(db, userId));
  const prepared = demo.mask(await listPrepared(db, userId));
  const now = new Date();
  const [submitted, details, fresh] = await Promise.all([
    countSubmittedSince(db, userId, new Date(now.getTime() - WEEK_MS)),
    getReviewCardDetails(db, userId, queue.awaiting.map((a) => a.id)),
    freshMatches(userId, now),
  ]);
  const canCreate = usableVaultKeyring() !== null;
  const prompts = new Map<string, React.ReactNode>();
  for (const a of queue.awaiting.filter((x) => x.reason === "WORKDAY_ACCOUNT")) {
    const prompt = await getWorkdayPrompt(db, userId, a.id);
    if (prompt) prompts.set(a.id, <WorkdayCard key={prompt.handoffId} applicationId={a.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} />);
  }
  const preparedPrompts = new Map<string, React.ReactNode>();
  for (const item of prepared.filter((x) => x.reason === "WORKDAY_ACCOUNT")) {
    const prompt = await getPreparedWorkdayPrompt(db, userId, item.id);
    if (prompt) preparedPrompts.set(item.id, <WorkdayCard key={prompt.handoffId} applicationId={item.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} />);
  }
  for (const [id, questions] of await loadForecasts(db, userId, queue.awaiting.map((a) => a.id), reportKeyring())) {
    prompts.set(id, (
      <>
        {prompts.get(id)}
        <details className="w-full">
          <summary className="tap cursor-pointer text-sm font-medium">Questions coming up ({questions.length})</summary>
          <UpcomingQuestions applicationId={id} questions={questions} />
        </details>
      </>
    ));
  }
  const batch = mergeBatch(queue.awaiting, prepared).length;
  const notify = queue.awaiting.map((a) => ({ key: `${a.id}:${a.waitingSince?.getTime() ?? 0}`, title: `${a.role} at ${a.company}` }));
  // The same total as the Review badge in the navigation.
  const needYou = queue.awaiting.length + prepared.length;

  return (
    <main className="mx-auto flex w-full max-w-[72rem] flex-1 flex-col gap-7 p-4 sm:p-8 lg:px-10">
      <AutoRefresh active intervalMs={10_000} />
      <PageHeader
        eyebrow={<Today />}
        title={needYou === 0 ? "Nothing needs you" : needYou === 1 ? "1 application needs you" : `${needYou} applications need you`}
        actions={
          <>
            <Link href="/applications" className={buttonClass("secondary")}>Add a job link</Link>
            {batch > 0 ? <Link href="/review/batch" className={buttonClass("primary")}>Review all ({batch})</Link> : null}
          </>
        }
      />
      <ReviewNotifier items={notify} />
      <section aria-label="Today at a glance">
        <dl className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
          <StatCard label="Needs you" value={queue.awaiting.length} tone="needs-you" />
          <StatCard label="Running now" value={queue.running.length} tone="active" />
          <StatCard label="Submitted, past 7 days" value={submitted} tone="submitted" />
          <StatCard label="Prepared, waiting" value={prepared.length} />
        </dl>
      </section>

      <HandoffGroupsSection userId={userId} />
      <HandoffKillerCard userId={userId} />

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <ReviewLists queue={queue} details={details} now={now} prompts={prompts}>
            <PreparedList items={prepared} now={now} prompts={preparedPrompts} />
          </ReviewLists>
        </div>
        <FreshMatches matches={demo.mask(fresh)} />
      </div>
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
