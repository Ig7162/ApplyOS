import { notFound, redirect } from "next/navigation";
import { isGreyedButton, isNoticeGate } from "@/domain/block-page";
import { Suspense } from "react";
import { z } from "zod";
import { AskFlow, type AskState } from "@/components/ask/ask-flow";
import { PageSkeleton } from "@/components/page-skeleton";
import { Presence } from "@/components/presence/presence";
import { OpenPreparedForm } from "@/components/review/prepared-list";
import { returnsByItself } from "@/domain/ending";
import { SiteAccountCard } from "@/components/accounts/site-account-card";
import { getPreparedSiteAccountPrompt, getSiteAccountPrompt } from "@/db/site-accounts";
import { WorkdayCard } from "@/components/workday/workday-card";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { listPrepared } from "@/db/prepared";
import { loadSaveOffers } from "@/db/profile-save";
import { getReviewQueue } from "@/db/review-queue";
import { getRunReport } from "@/db/run-reports";
import { getPreparedWorkdayPrompt, getWorkdayPrompt } from "@/db/workday-accounts";
import { buildQuestions, indexFromSearch, nextJob, startIndex } from "@/domain/ask-flow";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { newCropKey, signStorageKey } from "@/lib/storage";
import { getStorage, storageSigningSecret } from "@/lib/storage-server";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { ACCOUNT_SENTENCE, accountNeed } from "@/domain/workday-account";

const GATES: Record<string, string> = {
  CAPTCHA: "The site wants a CAPTCHA solved. Only you can do that.",
  LOGIN_REQUIRED: "The site wants you to sign in.",
  WORKDAY_ACCOUNT: "This employer needs a Workday account.",
  UNKNOWN_FIELD: "The form has something only you can do.",
};

async function AskContent({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string | string[] }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const found = await getOwnedLiveSummary(db, userId, parsed.data);
  if (!found) notFound();
  const demo = await loadDemo(db, userId);
  const app = demo.mask(found);
  const isPrepared = app.status === "FAILED" && app.failureCode === "PREPARED";
  const state: AskState =
    app.status === "AWAITING_HUMAN" ? "waiting" : isPrepared ? "prepared" : app.status === "RUNNING" || app.status === "QUEUED" ? "running" : app.status === "SUBMITTED" ? "submitted" : "over";

  const report = await getRunReport(db, userId, app.id, reportKeyring());
  const view = report?.readable ? report.view : null;
  const entries = view ? [...view.needsYou, ...view.ai, ...view.filled, ...view.autoAck, ...view.skipped] : [];
  // Built from the real report (the keys match the stored pictures), then masked for showing.
  const built = state === "over" || state === "submitted" ? [] : buildQuestions(entries, { prepared: isPrepared, demo: demo.on });
  // Demo mode shows no pictures of the form.
  const crops = await Promise.all(
    built.map(async (q) => {
      if (demo.on) return undefined;
      const key = newCropKey(userId, app.id, app.attemptCount, q.label);
      return (await getStorage().get(key)) ? `/api/files/${signStorageKey(storageSigningSecret(), key, 300)}` : undefined;
    }),
  );
  const questions = built.map((q, i) => ({ ...demo.mask(q), ...(crops[i] ? { crop: crops[i] } : {}) }));

  const [queue, prepared] = await Promise.all([getReviewQueue(db, userId), listPrepared(db, userId)]);
  const nextId = nextJob([...queue.awaiting.map((a) => a.id), ...prepared.filter((p) => (p.needs.length > 0 && !p.postingClosed && !p.archived) || p.id === app.id).map((p) => p.id)], app.id);

  const saves = demo.on ? {} : await loadSaveOffers(db, userId, entries, reportKeyring());

  const preparedItem = isPrepared ? prepared.find((p) => p.id === app.id) : undefined;
  // A closed posting cannot be finished: the live page says so and offers the posting and Discard.
  if (preparedItem?.postingClosed && !preparedItem.sent) redirect(`/applications/${app.id}/live?view=browser`);
  const reason = app.humanActionReason ?? preparedItem?.reason ?? null;
  const workday = state === "waiting" || isPrepared
    ? demo.mask((await getWorkdayPrompt(db, userId, app.id)) ?? (isPrepared ? await getPreparedWorkdayPrompt(db, userId, app.id) : null))
    : null;
  const site = state === "waiting" || isPrepared
    ? demo.mask((await getSiteAccountPrompt(db, userId, app.id)) ?? (isPrepared ? await getPreparedSiteAccountPrompt(db, userId, app.id) : null))
    : null;
  const gate = report && !view ? "The answers can't be shown here." : reason && reason !== "FINAL_REVIEW" ? (isNoticeGate(app.humanActionDetail) || isGreyedButton(app.humanActionDetail) ? app.humanActionDetail : ((accountNeed(reason, workday?.account?.status) && workday?.account ? ACCOUNT_SENTENCE[workday.account.status] : GATES[reason]) ?? null)) : null;
  const q = (await searchParams).q;
  const total = questions.length;

  return (
    <>
    <Presence applicationId={app.id} />
    <AskFlow
      key={`${app.id}:${app.attemptCount}`}
      applicationId={app.id}
      company={app.company}
      role={app.role}
      questions={questions}
      saves={saves}
      state={state}
      reason={reason}
      gate={gate}
      initialIndex={indexFromSearch(typeof q === "string" ? `q=${q}` : "", startIndex(questions), total)}
      nextHref={nextId ? `/applications/${nextId}/ask` : null}
      demo={demo.on}
      returns={preparedItem !== undefined && returnsByItself(preparedItem)}
      finish={isPrepared ? <OpenPreparedForm id={app.id} /> : null}
      task={workday ? <WorkdayCard key={workday.handoffId} applicationId={app.id} prompt={workday} canCreate={usableVaultKeyring() !== null} demo={demo.on} flat />
        : site ? <SiteAccountCard key={site.handoffId} applicationId={app.id} prompt={site} canCreate={usableVaultKeyring() !== null} demo={demo.on} flat /> : null}
    />
    </>
  );
}

export default function AskPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string | string[] }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AskContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
