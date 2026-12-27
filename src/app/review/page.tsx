import Link from "next/link";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { FreshMatches } from "@/components/review/fresh-matches";
import { DeckBanner } from "@/components/review/deck-banner";
import { HeldGroups, XrayLineView, xrayLines } from "@/components/xray/notices";
import { PreparedList } from "@/components/review/prepared-list";
import { ReviewLists } from "@/components/review/review-lists";
import { ReviewNotifier } from "@/components/review/review-notifier";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { WorkdayCard } from "@/components/workday/workday-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getFitProfile, getJobCriteria, listJobMatches } from "@/db/jobs";
import { listPrepared } from "@/db/prepared";
import { heldForReadiness } from "@/db/site-readiness";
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
    if (prompt) prompts.set(a.id, <WorkdayCard key={prompt.handoffId} applicationId={a.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} flat />);
  }
  const preparedPrompts = new Map<string, React.ReactNode>();
  for (const item of prepared.filter((x) => x.reason === "WORKDAY_ACCOUNT")) {
    const prompt = await getPreparedWorkdayPrompt(db, userId, item.id);
    if (prompt) preparedPrompts.set(item.id, <WorkdayCard key={prompt.handoffId} applicationId={item.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} flat />);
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
  const formLines = new Map(
    [...(await xrayLines(userId, queue.queued.map((q) => q.id)))].map(([id, line]) => [id, <XrayLineView key={id} applicationId={id} line={line} />]),
  );
  const notReady = await heldForReadiness(db, userId);
  const batch = mergeBatch(queue.awaiting, prepared).length;
  const notify = queue.awaiting.map((a) => ({ key: `${a.id}:${a.waitingSince?.getTime() ?? 0}`, title: `${a.role} at ${a.company}` }));
  // The same number as the Review badge in the navigation: what is waiting right now.
  const needYou = queue.awaiting.length;
  const counts = [
    `${queue.running.length} running`,
    `${prepared.length} prepared`,
    `${queue.queued.length} queued`,
    `${submitted} submitted this week`,
  ].join(" · ");

  return (
    <main className={pageClass}>
      <AutoRefresh active intervalMs={10_000} />
      <PageHeader
        title={needYou === 0 ? "Nothing is waiting" : needYou === 1 ? "1 needs you" : `${needYou} need you`}
        subtitle={counts}
        actions={
          <>
            <Link href="/applications" className={buttonClass("ghost")}>Add a job link</Link>
            <Link href="/setup" className={buttonClass("ghost")}>Never ask me again</Link>
            {batch > 0 ? <Link href="/review/batch" className={buttonClass("primary")}>Review {batch} filled {batch === 1 ? "form" : "forms"}</Link> : null}
          </>
        }
      />

      <HeldGroups userId={userId} />
      <DeckBanner userId={userId} />

      <ReviewLists queue={queue} details={details} now={now} prompts={prompts} formLines={formLines} notReady={notReady}>
        <PreparedList items={prepared} now={now} prompts={preparedPrompts} defaultOpen={needYou === 0 || preparedPrompts.size > 0} />
      </ReviewLists>
      <ReviewNotifier items={notify} />
      <FreshMatches matches={demo.mask(fresh)} />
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
