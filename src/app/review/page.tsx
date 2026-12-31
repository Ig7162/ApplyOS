import Link from "next/link";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { FreshMatches } from "@/components/review/fresh-matches";
import { DeckBanner } from "@/components/review/deck-banner";
import { HeldGroups, XrayLineView, xrayLines } from "@/components/xray/notices";
import { LastNight } from "@/components/review/last-night";
import { PreparedList } from "@/components/review/prepared-list";
import { ReviewLists } from "@/components/review/review-lists";
import { ReviewNotifier } from "@/components/review/review-notifier";
import { UnfinishedList } from "@/components/review/unfinished-list";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { WorkdayCard } from "@/components/workday/workday-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getFitProfile, getJobCriteria, listJobMatches } from "@/db/jobs";
import { listPrepared } from "@/db/prepared";
import { heldForReadiness } from "@/db/site-readiness";
import { countSubmittedSince, getReviewCardDetails, getReviewQueue, listUnfinished } from "@/db/review-queue";
import { getLastSummary, listRestarted, nightIds, nightReport } from "@/db/overnight";
import { getOvernightSettings } from "@/db/overnight-settings";
import { getPreparedWorkdayPrompt, getWorkdayPrompt } from "@/db/workday-accounts";
import { loadForecasts } from "@/db/question-forecast";
import { UpcomingQuestions } from "@/components/live/upcoming-questions";
import { reportKeyring } from "@/lib/report-keyring";
import { mergeBatch } from "@/domain/batch-review";
import { preparedEnding } from "@/domain/ending";
import { FRESH_WINDOW_MS, freshnessOf, postedLabel } from "@/domain/freshness";
import { scoreFit } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { summaryText } from "@/domain/overnight";
import { countTurn, turnHeadline, turnText, turnTotal, waitingEnding } from "@/domain/turn";
import { verifySession } from "@/lib/session";
import { usableVaultKeyring } from "@/lib/workday-crypto";

const WEEK_MS = 7 * 24 * 60 * 60_000;
/** How long the morning's card stays. */
const LAST_NIGHT_MS = 16 * 60 * 60_000;

/** The last night's result while it is news. Counted again on each look, so it follows what the user does with it. */
async function lastNight(userId: string, now: Date, loaded: Parameters<typeof nightReport>[3]) {
  const last = await getLastSummary(db, userId);
  if (!last?.summarizedAt || now.getTime() - last.summarizedAt.getTime() > LAST_NIGHT_MS) return null;
  const [report, ids, restarted] = await Promise.all([nightReport(db, userId, last.night, loaded), nightIds(db, userId, last.night), listRestarted(db, userId, last.night)]);
  return { summary: summaryText(report).replace(/^Overnight: /, ""), ids, restarted };
}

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
  const { timeZone } = await getOvernightSettings(db, userId);
  const [submitted, details, fresh, failed, night] = await Promise.all([
    countSubmittedSince(db, userId, new Date(now.getTime() - WEEK_MS)),
    getReviewCardDetails(db, userId, queue.awaiting.map((a) => a.id)),
    freshMatches(userId, now),
    listUnfinished(db, userId, now),
    lastNight(userId, now, { awaiting: queue.awaiting, prepared }),
  ]);
  const mine = prepared.filter((p) => preparedEnding(p).ending !== "CANT");
  const stuck = prepared.filter((p) => preparedEnding(p).ending === "CANT");
  const unfinished = demo.mask(failed);
  const ran = night?.ids ?? new Set<string>();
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
  const turn = countTurn([...queue.awaiting.map(waitingEnding), ...mine.map((p) => preparedEnding(p).ending)]);
  const counts = [
    ...(turnTotal(turn) > turn.ready ? [turnText(turn)] : []),
    `${queue.running.length} filling now`,
    `${queue.queued.length} queued`,
    `${submitted} submitted this week`,
  ].join(" · ");

  return (
    <main className={pageClass}>
      <AutoRefresh active intervalMs={10_000} />
      <PageHeader
        // The same number as the Review badge in the navigation.
        title={turnHeadline(turn)}
        subtitle={counts}
        actions={
          <>
            <Link href="/applications" className={buttonClass("ghost")}>Add a job link</Link>
            <Link href="/setup" className={buttonClass("ghost")}>Never ask me again</Link>
            {batch > 0 ? <Link href="/review/batch" className={buttonClass("primary")}>Review {batch} filled {batch === 1 ? "form" : "forms"}</Link> : null}
          </>
        }
      />

      {night ? <LastNight summary={night.summary} broke={unfinished.filter((f) => ran.has(f.id))} restarted={demo.mask(night.restarted)} /> : null}
      <HeldGroups userId={userId} />
      <DeckBanner userId={userId} />

      <ReviewLists queue={queue} details={details} now={now} prompts={prompts} formLines={formLines} notReady={notReady} saved={mine.length}>
        <PreparedList timeZone={timeZone} items={mine} now={now} prompts={preparedPrompts} defaultOpen={queue.awaiting.length === 0 || preparedPrompts.size > 0} />
        <UnfinishedList failed={unfinished} stuck={stuck} lastNight={ran} now={now} />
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
