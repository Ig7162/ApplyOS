import { verificationLabel } from "@/domain/claim-verification";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getReadyView, submitOffer } from "@/db/ready";
import { PageSkeleton } from "@/components/page-skeleton";
import { ReadyActions, RefreshWhileFilling } from "@/components/ready/ready-actions";
import { OutcomeSection } from "@/components/applications/outcome-section";
import { OpenPreparedForm } from "@/components/review/prepared-list";
import { ChangeControl } from "@/components/live/change-control";
import { ScreeningCard } from "@/components/screening/screening-card";
import { buttonClass } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { FitRing } from "@/components/ui/fit-ring";
import { WorkdayCard } from "@/components/workday/workday-card";
import { getPreparedWorkdayPrompt } from "@/db/workday-accounts";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

async function ReadyContent({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const found = await getReadyView(db, userId, parsed.data, reportKeyring());
  if (!found) notFound();
  const demo = await loadDemo(db, userId);
  const view = demo.mask(found);
  const id = parsed.data;
  const workday = view.failureCode === "PREPARED" ? demo.mask(await getPreparedWorkdayPrompt(db, userId, id)) : null;
  const { report, tailored } = view;
  const counts = report ? (report.readable ? report.view.counts : report.counts) : null;
  const blank = report?.readable ? [...report.view.needsYou, ...report.view.skipped] : [];
  const aiCount = report?.readable ? report.view.ai.length : 0;
  const requiredBlank = blank.filter((e) => e.required).length;
  const offer = submitOffer(view, report);
  const filling = view.status === "QUEUED" || view.status === "RUNNING";
  const prepared = view.failureCode === "PREPARED";
  const live = `/applications/${id}/live`;
  const answered = report?.readable ? [...report.view.ai, ...report.view.filled] : [];
  const all = report?.readable ? [...report.view.needsYou, ...report.view.skipped, ...report.view.autoAck, ...answered] : [];
  // Demo mode shows masked values, so nothing is offered for editing there.
  const change = !demo.on && (view.status === "AWAITING_HUMAN" || (prepared && report?.readable === true && report.valuesStored)) ? { applicationId: id, prepared } : null;
  const filled = report?.readable ? report.view.filled : [];

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-5 p-4 sm:p-8">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold">{view.company}</h1>
          <p className="break-words text-muted">{view.role}</p>
        </div>
        {view.fit !== null ? <FitRing score={view.fit} /> : null}
      </header>

      {tailored ? (
        <p className={`self-start rounded-full px-3 py-1 text-xs font-medium ${tailored.allVerified || tailored.needsLook === 0 ? "bg-teal-badge text-teal-badge-ink" : "bg-warn text-warn-ink"}`}>
          {tailored.allVerified ? "✓ Tailored resume, every claim verified" : `Tailored resume: ${verificationLabel(tailored)}`}
        </p>
      ) : null}

      {filling ? (
        <p role="status" className="text-sm">Still filling the form. This page updates by itself.</p>
      ) : view.status === "SUBMITTED" ? (
        <p role="status" className="text-lg font-semibold text-link">Submitted ✓</p>
      ) : view.failureCode === "SUBMIT_UNKNOWN" ? (
        <p role="alert" className="text-sm text-danger-ink">{SUBMIT_UNKNOWN_MESSAGE}</p>
      ) : view.status === "FAILED" && !prepared ? (
        <p role="alert" className="text-sm text-danger-ink">This run ended before it could be submitted.</p>
      ) : null}
      {filling ? <RefreshWhileFilling /> : null}
      {view.status === "SUBMITTED" ? <OutcomeSection userId={userId} applicationId={id} /> : null}

      {counts ? (
        <p className="text-sm">
          {counts.filled} filled · {counts.ai} AI wrote · {counts.needsYou + counts.skipped} left blank
          {aiCount > 0 ? <span className="block font-medium">Read the AI-written answers below before submitting.</span> : null}
          {requiredBlank > 0 ? <span className="block font-medium text-danger-ink">{requiredBlank} required {requiredBlank === 1 ? "field is" : "fields are"} blank.</span> : null}
        </p>
      ) : null}

      {prepared ? (
        <div className="flex flex-col gap-3">
          <p className="text-sm">The form was saved for you. Open it to refill, then submit.</p>
          {workday ? <WorkdayCard key={workday.handoffId} applicationId={id} prompt={workday} canCreate={usableVaultKeyring() !== null} demo={demo.on} /> : null}
          <OpenPreparedForm id={id} />
          <Link href={live} className={buttonClass("secondary", "w-full min-h-14")}>Open live view</Link>
          <Link href="/review" className={buttonClass("ghost", "w-full min-h-14")}>Not now</Link>
        </div>
      ) : view.status === "SUBMITTED" ? (
        <Link href={live} className={buttonClass("secondary", "w-full min-h-14")}>See the details</Link>
      ) : (
        <>
          {!offer.offer && view.status === "AWAITING_HUMAN" ? <p className="text-sm text-muted">{offer.why}</p> : null}
          <ReadyActions applicationId={id} offerSubmit={offer.offer} />
        </>
      )}
      {counts && (aiCount > 0 || blank.length > 0 || (change !== null && filled.length > 0)) ? (
        <FeatureCard collapsible title="Answers to check" status={`${aiCount} AI wrote · ${blank.length} left blank`}>
          {aiCount > 0 && report?.readable ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">AI wrote these</h3>
              {report.view.ai.map((e, i) => (
                <div key={`${e.label}-${i}`} className="border-t border-line pt-2 text-sm">
                  <p className="font-medium">{e.label}</p>
                  <p className="whitespace-pre-wrap break-words">{e.value ?? <span className="text-muted">Not saved. Read it in the live view.</span>}</p>
                  <ChangeControl entry={e} all={all} offer={change} />
                </div>
              ))}
            </div>
          ) : null}
          {blank.length > 0 ? (
            <div className="text-sm">
              <h3 className="font-semibold">Left blank</h3>
              <ul className="list-disc pl-5">
                {blank.map((e, i) => (
                  <li key={`${e.label}-${i}`} className={e.required ? "text-danger-ink" : ""}>{e.label}{e.required ? " (required)" : ""}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {change && filled.length > 0 ? (
            <details className="text-sm" open={filled.some((e) => e.fix) || undefined}>
              <summary className="cursor-pointer py-3 font-semibold">Filled ({filled.length})</summary>
              {filled.map((e, i) => (
                <div key={`${e.label}-${i}`} className="border-t border-line py-2">
                  <p className="break-words"><span className="font-medium">{e.label}</span> → {e.value ?? <span className="text-muted">(value not shown)</span>}</p>
                  <ChangeControl entry={e} all={all} offer={change} />
                </div>
              ))}
            </details>
          ) : null}
        </FeatureCard>
      ) : null}
      {filling ? null : <ScreeningCard userId={userId} applicationId={id} />}
    </main>
  );
}

export default function ReadyPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ReadyContent params={params} />
    </Suspense>
  );
}
