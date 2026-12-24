import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { z } from "zod";
import { Badge, badgeVariantFor, type BadgeStatus } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Initial } from "@/components/ui/initial";
import { LinkTabs } from "@/components/ui/link-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { TagRow } from "@/components/ui/tag-row";
import { pageClass } from "@/components/ui/page";
import { countStages, PIPELINE_LABELS, PIPELINE_STAGES, pipelineStage, type PipelineStage } from "@/domain/pipeline";
import { db } from "@/db";
import { countContactsByCompany } from "@/db/contacts";
import { loadDemo } from "@/db/demo-mode";
import { KnownLink } from "@/components/network/known-link";
import { listApplications } from "@/db/applications";
import { estimateForApplications } from "@/db/closing-soon";
import { getOvernightSettings } from "@/db/overnight";
import { listReportCounts } from "@/db/run-reports";
import { loadForecasts } from "@/db/question-forecast";
import { reportKeyring } from "@/lib/report-keyring";
import { listSubmissions } from "@/db/submissions";
import { listAutoTailored } from "@/db/tailored-resumes";
import { PreparedActions } from "@/components/review/prepared-list";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { dailyCapMessage, getDailyRunCap } from "@/db/run-quota";
import { failureWording } from "@/domain/failure-wording";
import { formatReportCounts } from "@/domain/fill-report";
import { AddApplicationForm } from "@/components/applications/add-application-form";
import { NudgeCard } from "@/components/applications/nudge-card";
import { OutcomeMenu } from "@/components/applications/outcome-menu";
import { outcomeSummary } from "@/components/applications/outcome-section";
import { listOutcomes, speedForApplications } from "@/db/outcomes";
import { movesFastTag } from "@/domain/fast-loop";
import { verifySession } from "@/lib/session";
import { cancelApplicationAction, queueForTonightAction, retryApplicationAction } from "./actions";

const STAGE_BADGE: Readonly<Record<PipelineStage, BadgeStatus>> = {
  queued: "QUEUED", running: "RUNNING", "needs-you": "AWAITING_HUMAN", prepared: "PREPARED", submitted: "SUBMITTED", failed: "FAILED",
};
const stageParam = z.enum(["all", ...PIPELINE_STAGES]).catch("all");

function IdForm({ id, action, children, danger }: { id: string; action: (f: FormData) => Promise<void>; children: string; danger?: boolean }) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" className={buttonClass(danger ? "danger" : "secondary")}>{children}</button>
    </form>
  );
}

async function ApplicationsContent({ searchParams }: { searchParams: PageProps<"/applications">["searchParams"] }) {
  const { userId } = await verifySession();
  const query = await searchParams;
  const capHit = query.limit !== undefined;
  const stage = stageParam.parse(query.status);
  const cap = capHit ? await getDailyRunCap(db, userId) : 0;
  const rows = await listApplications(db, userId);
  const overnight = (await getOvernightSettings(db, userId)).enabled;
  const reports = await listReportCounts(db, userId, rows.map((r) => r.id));
  const submitted = await listSubmissions(db, userId, rows.map((r) => r.id));
  const autoTailored = await listAutoTailored(db, userId, rows.map((r) => r.id));
  const known = await countContactsByCompany(db, userId, rows.map((r) => r.company));
  const counts = countStages(rows);
  const outcomes = await listOutcomes(db, userId, rows.map((r) => r.id));
  const demo = await loadDemo(db, userId);
  const speeds = await speedForApplications(db, userId, rows.map((r) => r.id));
  const waitingIds = rows.filter((r) => ["queued", "prepared"].includes(pipelineStage(r))).map((r) => r.id);
  const closing = await estimateForApplications(db, userId, waitingIds, new Date());
  const upcoming = await loadForecasts(db, userId, waitingIds, reportKeyring());
  const shown = stage === "all" ? rows : rows.filter((r) => pipelineStage(r) === stage);
  return (
    <main className={pageClass}>
      <PageHeader title="Applications" subtitle={rows.length >= 100 ? "Your 100 most recent applications" : undefined} />
      {capHit ? <p role="alert" className="text-sm text-danger-ink">{dailyCapMessage(cap)}</p> : null}
      <AddApplicationForm overnight={overnight} />
      <NudgeCard userId={userId} />
      <LinkTabs
        label="Application status"
        active={stage}
        tabs={[
          { id: "all", label: "All", href: "/applications", count: rows.length },
          ...PIPELINE_STAGES.map((s) => ({ id: s, label: PIPELINE_LABELS[s], href: `/applications?status=${s}`, count: counts[s] })),
        ]}
      >
        <h2 className="sr-only">{stage === "all" ? "All applications" : PIPELINE_LABELS[stage]}</h2>
        {shown.length === 0 ? (
          <EmptyState title={rows.length === 0 ? "Nothing queued yet." : "Nothing here."}>
            Pick roles on the <Link href="/jobs" className="underline">Jobs</Link> page, or paste a link above.
          </EmptyState>
        ) : (
          <ul className="flex flex-col gap-3">
            {shown.map((r) => {
              const report = reports.get(r.id);
              const submission = submitted.get(r.id);
              const resumeId = autoTailored.get(r.id);
              const at = pipelineStage(r);
              const estimate = closing.get(r.id);
              const speed = speeds.get(r.id);
              const fast = speed ? movesFastTag(speed) : null;
              return (
                <li key={r.id} className={`${cardClass} flex flex-wrap items-center gap-4`}>
                  <Initial name={r.company} />
                  <div className="min-w-0 flex-[1_1_15rem]">
                    <h3 className="font-sans text-base font-semibold">
                      <Link href={`/applications/${r.id}/live`} className="tap hover:underline">{r.role}</Link>
                    </h3>
                    <p className="text-sm text-muted">{r.company}</p>
                    <a href={r.jobUrl} title={r.jobUrl} target="_blank" rel="noopener noreferrer" className="tap text-xs text-muted underline">View posting</a>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {report ? (
                        <Link href={`/applications/${r.id}/live`} className={`tap text-xs underline ${report.needsYou > 0 ? "text-danger-ink" : "text-muted"}`}>
                          {formatReportCounts(report, r.status === "SUBMITTED")}
                        </Link>
                      ) : null}
                      {upcoming.has(r.id) ? (
                        <Link href={`/applications/${r.id}/live#upcoming`} className="tap text-xs text-link underline">Answer upcoming questions</Link>
                      ) : null}
                    </div>
                  </div>
                  <Badge variant={badgeVariantFor(STAGE_BADGE[at])}>
                    {PIPELINE_LABELS[at]}
                    {at === "failed" && r.failureCode ? ` · ${failureWording(r.failureCode)}` : ""}
                  </Badge>
                  <TagRow
                    tags={[
                      estimate?.label === "Closing soon" && { key: "closing", label: "Closing soon", node: <span title={estimate.reason}><Badge variant="needs-you">Closing soon</Badge></span> },
                      r.status === "QUEUED" && r.overnightHold && { key: "tonight", label: "Tonight", node: <Badge variant="submitted">Tonight</Badge> },
                      known.has(r.company) && { key: "known", label: `You know ${known.get(r.company)!} at ${r.company}`, node: <KnownLink count={known.get(r.company)!} company={r.company} role={r.role} /> },
                      r.firstHour && { key: "first", label: "First-hour", node: <Badge variant="active">First-hour</Badge> },
                      fast && { key: "fast", label: fast.label, node: <span title={fast.title}><Badge variant="active">{fast.label}</Badge></span> },
                    ]}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    {r.status === "RUNNING" || r.status === "AWAITING_HUMAN" ? (
                      <Link href={`/applications/${r.id}/live`} className={buttonClass(r.status === "AWAITING_HUMAN" ? "primary" : "secondary")}>
                        {r.status === "AWAITING_HUMAN" ? "Take over" : "Watch"}
                        <span className="sr-only">: {r.role} at {r.company}</span>
                      </Link>
                    ) : null}
                    {r.status === "QUEUED" ? <IdForm id={r.id} action={cancelApplicationAction} danger>Cancel</IdForm> : null}
                    {overnight && ((at === "queued" && !r.overnightHold) || (at === "failed" && !submission)) ? (
                      <IdForm id={r.id} action={queueForTonightAction}>Queue for tonight</IdForm>
                    ) : null}
                    {at === "prepared" ? <PreparedActions id={r.id} /> : null}
                    {at === "failed" && !submission ? <IdForm id={r.id} action={retryApplicationAction}>Retry</IdForm> : null}
                  </div>
                  {r.status === "SUBMITTED" ? <OutcomeMenu applicationId={r.id} summary={demo.mask(outcomeSummary(outcomes.get(r.id) ?? []))} /> : null}
                  {resumeId ? (
                    <p className="w-full text-xs text-muted">
                      Tailored automatically ·{" "}
                      <a className="text-link underline" href={`/api/tailored-resumes/${resumeId}/preview`} target="_blank" rel="noopener noreferrer">Preview</a>
                    </p>
                  ) : null}
                  {submission?.submittedAt ? (
                    <Link href={`/applications/${r.id}/live`} className="tap w-full text-xs text-link underline">{submission.auto ? "Submitted automatically" : "Submitted"} · view screenshots</Link>
                  ) : null}
                  {submission && r.status === "FAILED" ? (
                    <form action={retryApplicationAction} className="flex w-full flex-wrap items-center gap-3 text-xs">
                      <input type="hidden" name="id" value={r.id} />
                      <span role="alert" className="text-danger-ink">{SUBMIT_UNKNOWN_MESSAGE}</span>
                      <Link href={`/applications/${r.id}/live`} className="tap underline">View screenshots</Link>
                      <label className="flex min-h-11 items-center gap-1">
                        <input type="checkbox" name="checkedNotSubmitted" value="yes" required />
                        I checked: it did not go through
                      </label>
                      <button type="submit" className={buttonClass("secondary")}>Retry</button>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </LinkTabs>
    </main>
  );
}

export default function ApplicationsPage({ searchParams }: PageProps<"/applications">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ApplicationsContent searchParams={searchParams} />
    </Suspense>
  );
}
