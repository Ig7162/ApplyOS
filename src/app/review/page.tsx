import Link from "next/link";
import { VacationNote } from "@/components/shell/vacation-note";
import { getJobSearches } from "@/db/job-searches";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { FreshMatches } from "@/components/review/fresh-matches";
import { DeckNotes } from "@/components/review/deck-banner";
import { HeldGroups, XrayLineView, xrayLines } from "@/components/xray/notices";
import { LastNight } from "@/components/review/last-night";
import { NextUp } from "@/components/review/next-up";
import { DiscardedNotice } from "@/components/applications/discarded-notice";
import { PreparedList, PreparedRows, ShelvedLists } from "@/components/review/prepared-list";
import { ReviewLists, WaitingRuns } from "@/components/review/review-lists";
import { TodayBox } from "@/components/review/today-box";
import { ReviewNotifier } from "@/components/review/review-notifier";
import { UnfinishedList } from "@/components/review/unfinished-list";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { CreateAndSignIn } from "@/components/accounts/create-and-sign-in";
import { SiteAccountCard } from "@/components/accounts/site-account-card";
import { getPreparedSiteAccountPrompt, getSiteAccountPrompt } from "@/db/site-accounts";
import { listAccountApprovals } from "@/lib/site-approval";
import { SignInAll } from "@/components/workday/sign-in-all";
import { WorkdayCard } from "@/components/workday/workday-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getFitProfile, listJobMatches } from "@/db/jobs";
import { listPrepared } from "@/db/prepared";
import { countFinishing, loadDeck } from "@/db/question-deck";
import { heldForReadiness } from "@/db/site-readiness";
import { countSubmittedSince, getReviewCardDetails, getReviewQueue, listUnfinished } from "@/db/review-queue";
import { getLastSummary, listRestarted, nightIds, nightReport } from "@/db/overnight";
import { getPreparedWorkdayPrompt, getWorkdayPrompt } from "@/db/workday-accounts";
import { loadForecasts } from "@/db/question-forecast";
import { UpcomingQuestions } from "@/components/live/upcoming-questions";
import { reportKeyring } from "@/lib/report-keyring";
import { mergeBatch } from "@/domain/batch-review";
import { preparedEnding } from "@/domain/ending";
import { FRESH_WINDOW_MS, freshnessOf, postedLabel } from "@/domain/freshness";
import { bestScoreFit } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { summaryText } from "@/domain/overnight";
import { nextUp, todayRows } from "@/domain/review-today";
import { countTurn, shelfOf, turnBreakdown, turnHeadline, turnTotal, waitingEnding, type Shelf } from "@/domain/turn";
import { verifySession } from "@/lib/session";
import { DoneForToday, FirstWeekList, SinceLine } from "@/components/today/today-notes";
import { VisitMark } from "@/components/today/visit-mark";
import { countNewMatches, getDoneToday, getFirstWeekFacts, getTodayMarks, hasApplications } from "@/db/today";
import { countSince, firstWeek, sinceItems, visitWindow } from "@/domain/today";
import { loadPushEnv } from "@/lib/push-env";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { listSavedSignIns } from "@/lib/workday-sign-in";
import { accountNeedText } from "@/domain/workday-account";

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
    getJobSearches(db, userId),
    getFitProfile(db, userId, now),
  ]);
  return matches
    .map((m) => {
      const signals = jobSignalsSchema.safeParse(m.signals);
      return {
        id: m.matchId,
        title: m.title,
        meta: [m.company, m.location, postedLabel(freshnessOf(m, now), now)].filter(Boolean).join(" · "),
        score: bestScoreFit({ ...m, signals: signals.success ? signals.data : null }, criteria, profile).score,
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
  const [submitted, details, fresh, failed, night] = await Promise.all([
    countSubmittedSince(db, userId, new Date(now.getTime() - WEEK_MS)),
    getReviewCardDetails(db, userId, queue.awaiting.map((a) => a.id)),
    freshMatches(userId, now),
    listUnfinished(db, userId, now),
    lastNight(userId, now, { awaiting: queue.awaiting, prepared }),
  ]);
  const on = (shelf: Shelf) => prepared.filter((p) => shelfOf({ ...p, ending: preparedEnding(p).ending }) === shelf);
  const [mine, stuck, closed, archived] = [on("waiting"), on("cant"), on("closed"), on("archived")];
  const unfinished = demo.mask(failed);
  const ran = night?.ids ?? new Set<string>();
  const canCreate = usableVaultKeyring() !== null;
  const prompts = new Map<string, React.ReactNode>();
  for (const a of queue.awaiting.filter((x) => x.reason === "WORKDAY_ACCOUNT")) {
    const prompt = await getWorkdayPrompt(db, userId, a.id);
    if (prompt) prompts.set(a.id, <WorkdayCard key={prompt.handoffId} applicationId={a.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} flat hidePassword />);
  }
  const preparedPrompts = new Map<string, React.ReactNode>();
  for (const item of prepared.filter((x) => x.reason === "WORKDAY_ACCOUNT")) {
    const prompt = await getPreparedWorkdayPrompt(db, userId, item.id);
    if (prompt) preparedPrompts.set(item.id, <WorkdayCard key={prompt.handoffId} applicationId={item.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} flat hidePassword />);
  }
  for (const a of queue.awaiting.filter((x) => x.reason === "LOGIN_REQUIRED")) {
    const prompt = await getSiteAccountPrompt(db, userId, a.id);
    if (prompt) prompts.set(a.id, <SiteAccountCard key={prompt.handoffId} applicationId={a.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} flat hidePassword />);
  }
  for (const item of prepared.filter((x) => x.reason === "LOGIN_REQUIRED")) {
    const prompt = await getPreparedSiteAccountPrompt(db, userId, item.id);
    if (prompt) preparedPrompts.set(item.id, <SiteAccountCard key={prompt.handoffId} applicationId={item.id} prompt={demo.mask(prompt)} canCreate={canCreate} demo={demo.on} flat hidePassword />);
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
  const accounts = canCreate ? demo.mask(await listAccountApprovals(db, userId)) : [];
  const formLines = new Map(
    [...(await xrayLines(userId, queue.queued.map((q) => q.id)))].map(([id, line]) => [id, <XrayLineView key={id} applicationId={id} line={line} />]),
  );
  const notReady = await heldForReadiness(db, userId);
  const filled = mergeBatch(queue.awaiting, prepared).length;
  const notify = queue.awaiting.map((a) => ({ key: `${a.id}:${a.waitingSince?.getTime() ?? 0}`, title: `${a.role} at ${a.company}` }));
  const turn = countTurn([...queue.awaiting.map(waitingEnding), ...mine.map((p) => preparedEnding(p).ending)]);
  const signInReady = canCreate ? (await listSavedSignIns(db, userId)).filter((e) => e.canStart).length : 0;
  const [{ deck }, finishing] = await Promise.all([loadDeck(db, userId, reportKeyring()), countFinishing(db, userId)]);
  const saved = mine.map((item) => ({ item, ending: preparedEnding(item).ending, since: item.preparedAt }));
  const signIn = saved.filter((s) => s.ending === "SIGN_IN").map((s) => s.item);
  // Ready ones and sign-ins have rows of their own; these do not.
  const others = saved.filter((s) => s.ending === "CHECK" || s.ending === "ANSWER").map((s) => s.item);
  const fresher = demo.mask(fresh);
  const signInHint = accountNeedText([
    ...signIn.map((s) => s.savedAccount),
    ...queue.awaiting.filter((a) => waitingEnding(a) === "SIGN_IN").map((a) => a.savedAccount),
  ]);
  const rows = todayRows(turn, deck, queue.running.length + queue.queued.length + unfinished.length + stuck.length + closed.length + archived.length + fresher.length + (night ? 1 : 0), signInHint);
  // Sign-ins with the browser still open are in the list at the top of the page.
  const openSignIns = turn.signIn - signIn.length;

  const marks = await getTodayMarks(db, userId);
  const { since } = visitWindow(marks, now);
  const news = since
    ? sinceItems(countSince(
        since,
        await countNewMatches(db, userId, since),
        [
          ...queue.awaiting.map((a) => ({ ending: waitingEnding(a), at: a.waitingSince })),
          ...mine.map((p) => ({ ending: preparedEnding(p).ending, at: p.preparedAt })),
        ],
        failed.map((f) => f.failedAt),
      ))
    : [];
  const steps = marks.checklistDoneAt ? null : firstWeek(await getFirstWeekFacts(db, userId, { push: loadPushEnv().vapid !== null }));
  const nothingWaiting = turnTotal(turn) === 0 && deck.questions === 0;
  const done = nothingWaiting && (await hasApplications(db, userId)) ? await getDoneToday(db, userId, now) : null;

  return (
    <main className={pageClass}>
      <VisitMark />
      <VacationNote userId={userId} />
      <AutoRefresh active intervalMs={10_000} />
      <PageHeader
        title="Today"
        // The same number as the Review badge in the navigation.
        subtitle={turnHeadline(turn)}
        actions={
          <>
            <Link href="/applications" className={buttonClass("ghost")}>Add a job link</Link>
            <Link href="/setup" className={buttonClass("ghost")}>Never ask me again</Link>
          </>
        }
      />
      <DiscardedNotice userId={userId} />
      {turnTotal(turn) > 0 ? <p className="text-sm text-muted">{turnBreakdown(turn)}</p> : null}
      <SinceLine items={news} />
      {turn.ready === 0 && deck.questions === 0 ? null : <Link href="/review/sprint?start=1" className={buttonClass("secondary", "self-start")}>I have 10 minutes</Link>}
      <WaitingRuns awaiting={queue.awaiting} details={details} now={now} prompts={prompts} />

      {done ? (
        <DoneForToday done={done} running={queue.running.length} />
      ) : nothingWaiting ? (
        <EmptyState title="Nothing is waiting for you.">
          Pick roles on the <Link href="/jobs" className="underline">Jobs</Link> page to queue more.
        </EmptyState>
      ) : null}
      {steps ? <FirstWeekList list={steps} /> : null}
      <TodayBox
        rows={rows}
        signIn={
          <>
            {accounts.length > 0 ? <CreateAndSignIn items={accounts} demo={demo.on} /> : null}
            {accounts.some((a) => a.workday) ? <Link href="/review/workday-accounts" className="tap text-xs text-link underline">Workday accounts</Link> : null}
            <SignInAll count={signInReady} demo={demo.on} linked />
            <PreparedRows items={signIn} prompts={preparedPrompts} />
            {openSignIns > 0 ? <p className="py-2 text-sm text-muted">{openSignIns} {openSignIns === 1 ? "is" : "are"} open above.</p> : null}
          </>
        }
        rest={
          <>
            {night ? <LastNight summary={night.summary} broke={unfinished.filter((f) => ran.has(f.id))} restarted={demo.mask(night.restarted)} /> : null}
            <HeldGroups userId={userId} />
            <ReviewLists queue={queue} formLines={formLines} notReady={notReady}>
              <PreparedList items={others} />
              <UnfinishedList failed={unfinished} stuck={stuck} lastNight={ran} now={now} />
              <ShelvedLists closed={closed} archived={archived} />
            </ReviewLists>
            <FreshMatches matches={fresher} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted">{submitted} submitted this week</p>
              {filled > turn.ready ? <Link href="/review/batch" className={buttonClass("ghost")}>Review {filled} filled forms ({turn.ready} ready to submit)</Link> : null}
            </div>
          </>
        }
      />
      <DeckNotes deck={deck} finishing={finishing} withoutQuestions />
      <NextUp items={nextUp(saved).map((s) => s.item)} />
      <ReviewNotifier items={notify} />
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
