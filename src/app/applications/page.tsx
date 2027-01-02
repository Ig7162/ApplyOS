import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { z } from "zod";
import { ApplicationRow } from "@/components/applications/application-row";
import { EmptyState } from "@/components/ui/empty-state";
import { MoreList } from "@/components/ui/more-list";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass, pillClass } from "@/components/ui/page";
import { groupRepeats, repeatKey } from "@/domain/repeats";
import { GROUP_LABELS, groupOf, PIPELINE_GROUPS, PIPELINE_STAGES, pipelineStage } from "@/domain/pipeline";
import { ARCHIVE_AFTER_DAYS } from "@/domain/archive";
import { BulkBar } from "@/components/applications/bulk-bar";
import { DiscardedNotice } from "@/components/applications/discarded-notice";
import { preparedEnding } from "@/domain/ending";
import { shelfOf, type Shelf } from "@/domain/turn";
import { db } from "@/db";
import { countContactsByCompany } from "@/db/contacts";
import { loadDemo } from "@/db/demo-mode";
import { HeldGroups, XrayLineView, xrayLines } from "@/components/xray/notices";
import { listApplications } from "@/db/applications";
import { flagsForApplications } from "@/db/posting-flags";
import { estimateForApplications } from "@/db/closing-soon";
import { getOvernightSettings } from "@/db/overnight";
import { listReportCounts } from "@/db/run-reports";
import { heldForReadiness } from "@/db/site-readiness";
import { listPrepared } from "@/db/prepared";
import { savedAccountsFor } from "@/db/workday-accounts";
import { listProofs } from "@/db/form-proofs";
import { loadForecasts } from "@/db/question-forecast";
import { reportKeyring } from "@/lib/report-keyring";
import { listSubmissions } from "@/db/submissions";
import { listAutoTailored } from "@/db/tailored-resumes";
import { listClearanceWarnings } from "@/db/posting-warnings";
import { CLEARANCE_WARNING } from "@/domain/posting-requirements";
import { dailyCapMessage, getDailyRunCap } from "@/db/run-quota";
import { AddApplicationForm } from "@/components/applications/add-application-form";
import { VacationNote } from "@/components/shell/vacation-note";
import { NudgeCard } from "@/components/applications/nudge-card";
import { calendarEvents, outcomeSummary } from "@/components/applications/outcome-section";
import { listOutcomes, speedForApplications } from "@/db/outcomes";
import { movesFastTag } from "@/domain/fast-loop";
import { verifySession } from "@/lib/session";

/** Far more than anyone has: the counts here must match the ones on Review and in the navigation. */
const LIST_LIMIT = 2000;

const SHELVES: ReadonlyArray<{ shelf: Exclude<Shelf, "waiting">; title: string; hint: string }> = [
  { shelf: "closed", title: "Posting closed", hint: "Nothing to send them to. View or discard." },
  { shelf: "cant", title: "Can't be done here", hint: "Apply on the site yourself, or discard." },
  { shelf: "archived", title: "Archived", hint: `Left alone for ${ARCHIVE_AFTER_DAYS} days. Nothing was deleted.` },
];

// Older links filter by a single stage; the chips filter by group.
const statusParam = z.enum(["all", "in-progress", "done", ...PIPELINE_STAGES]).catch("all");

async function ApplicationsContent({ searchParams }: { searchParams: PageProps<"/applications">["searchParams"] }) {
  const { userId } = await verifySession();
  const query = await searchParams;
  const capHit = query.limit !== undefined;
  const filter = statusParam.parse(query.status);
  const cap = capHit ? await getDailyRunCap(db, userId) : 0;
  const rows = await listApplications(db, userId, LIST_LIMIT);
  const { enabled: overnight, timeZone } = await getOvernightSettings(db, userId);
  const reports = await listReportCounts(db, userId, rows.map((r) => r.id));
  const parked = new Map((await listPrepared(db, userId)).map((p) => [p.id, p]));
  const proofs = await listProofs(db, userId, rows.filter((r) => r.status === "AWAITING_HUMAN").map((r) => r.id));
  const savedAccounts = await savedAccountsFor(db, userId, rows.filter((r) => r.status === "AWAITING_HUMAN").map((r) => ({ id: r.id, jobUrl: r.jobUrl, reason: r.humanActionReason })));
  const submitted = await listSubmissions(db, userId, rows.map((r) => r.id));
  const autoTailored = await listAutoTailored(db, userId, rows.map((r) => r.id));
  const clearance = await listClearanceWarnings(db, userId, rows.map((r) => r.id), reportKeyring());
  const known = await countContactsByCompany(db, userId, rows.map((r) => r.company));
  const outcomes = await listOutcomes(db, userId, rows.map((r) => r.id));
  const demo = await loadDemo(db, userId);
  const speeds = await speedForApplications(db, userId, rows.map((r) => r.id));
  const waitingIds = rows.filter((r) => ["queued", "prepared"].includes(pipelineStage(r))).map((r) => r.id);
  const closing = await estimateForApplications(db, userId, waitingIds, new Date());
  const upcoming = await loadForecasts(db, userId, waitingIds, reportKeyring());
  const formLines = await xrayLines(userId, rows.filter((r) => r.status === "QUEUED").map((r) => r.id));
  const notReady = await heldForReadiness(db, userId);
  const flags = await flagsForApplications(db, userId, rows.filter((r) => r.status !== "SUBMITTED").map((r) => r.id), new Date());
  const shelfFor = (r: (typeof rows)[number]): Shelf => {
    const p = pipelineStage(r) === "prepared" ? parked.get(r.id) : undefined;
    return p ? shelfOf({ ...p, ending: preparedEnding(p).ending }) : "waiting";
  };
  const listed = rows.filter((r) => shelfFor(r) === "waiting" && tagged(r));
  const tags = [...new Set(rows.flatMap((r) => r.tags))].sort((a, b) => a.localeCompare(b));
  const tag = typeof query.tag === "string" && tags.includes(query.tag) ? query.tag : null;
  const tagged = (r: (typeof rows)[number]) => tag === null || r.tags.includes(tag);
  const href = (status: string | null, withTag: string | null) => {
    const q = new URLSearchParams({ ...(status ? { status } : {}), ...(withTag ? { tag: withTag } : {}) }).toString();
    return q ? `/applications?${q}` : "/applications";
  };
  const grouped = PIPELINE_GROUPS.map((group) => ({
    group,
    total: listed.filter((r) => groupOf(pipelineStage(r)) === group).length,
    rows: listed.filter((r) => {
      const at = pipelineStage(r);
      return groupOf(at) === group && (filter === "all" || filter === group || filter === at);
    }),
  }));
  const activeGroup = filter === "all" ? null : filter === "in-progress" || filter === "done" ? filter : groupOf(filter);
  const row = (r: (typeof rows)[number]) => {
    const speed = speeds.get(r.id);
    return (
      <ApplicationRow
        key={r.id}
        row={demo.on ? { ...r, tags: demo.mask(r.tags) } : r}
        report={reports.get(r.id)}
        shelf={shelfFor(r)}
        parked={parked.get(r.id)}
        proof={proofs.get(r.id)}
        savedAccount={savedAccounts.get(r.id)}
        submission={submitted.get(r.id)}
        resumeId={autoTailored.get(r.id)}
        known={known.get(r.company)}
        flags={flags.get(r.id)}
        warning={clearance.has(r.id) ? CLEARANCE_WARNING : undefined}
        closing={closing.get(r.id)}
        fast={speed ? movesFastTag(speed) : null}
        upcoming={upcoming.has(r.id)}
        notReady={notReady.get(r.id)}
        demo={demo.on}
        formLine={formLines.has(r.id) && !notReady.has(r.id) ? <XrayLineView applicationId={r.id} line={formLines.get(r.id)!} /> : null}
        overnight={overnight}
        outcome={r.status === "SUBMITTED" ? demo.mask(outcomeSummary(outcomes.get(r.id) ?? [], timeZone)) : null}
        calendar={r.status === "SUBMITTED" && !demo.on ? calendarEvents(outcomes.get(r.id) ?? []) : []}
      />
    );
  };
  // The same role at the same place is one entry; the others open under it. Nothing is merged or removed.
  const merged = (list: typeof rows) =>
    groupRepeats(list, (r) => repeatKey({ company: r.company, title: r.role, location: r.location ?? "" })).map(({ key, items: [lead, ...rest] }) =>
      rest.length === 0 ? (
        row(lead!)
      ) : (
        <li key={key}>
          <ul>{row(lead!)}</ul>
          <details className="px-4 pb-2">
            <summary className="tap cursor-pointer text-[0.8125rem] font-medium text-link underline">
              {rest.length + 1} applications for this role{lead!.location ? ` in ${lead!.location}` : ""} · show the other {rest.length}
            </summary>
            <ul className="mt-1 divide-y divide-line border-t border-line">{rest.map(row)}</ul>
          </details>
        </li>
      ),
    );
  return (
    <main className={pageClass}>
      <PageHeader title="Applications" subtitle={rows.length >= LIST_LIMIT ? `Your ${LIST_LIMIT} most recent applications` : undefined} />
      {capHit ? <p role="alert" className="text-sm text-danger-ink">{dailyCapMessage(cap)}</p> : null}
      <AddApplicationForm overnight={overnight} compact />
      <VacationNote userId={userId} />
      <NudgeCard userId={userId} />
      <HeldGroups userId={userId} />
      {rows.length > 0 ? (
        <nav aria-label="Filter applications" className="flex gap-1.5 overflow-x-auto">
          {grouped.map((g) => (
            <Link
              key={g.group}
              href={href(activeGroup === g.group ? null : g.group, tag)}
              scroll={false}
              aria-current={activeGroup === g.group ? "true" : undefined}
              className={`${pillClass} shrink-0`}
            >
              {GROUP_LABELS[g.group]}
              <span className={`font-mono ${g.group === "needs-you" && g.total > 0 ? "text-warn-ink" : ""}`}>{g.total}</span>
            </Link>
          ))}
        </nav>
      ) : null}
      {tags.length > 0 ? (
        <details open={tag !== null} className="text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center text-link underline">{tag === null ? "Filter by tag" : `Tag: ${demo.mask(tag)}`}</summary>
          <nav aria-label="Filter by tag" className="flex flex-wrap gap-1.5">
            {tags.map((t) => (
              <Link key={t} href={href(activeGroup, tag === t ? null : t)} scroll={false} aria-current={tag === t ? "true" : undefined} className={pillClass}>
                {demo.mask(t)}
              </Link>
            ))}
          </nav>
        </details>
      ) : null}
      <DiscardedNotice userId={userId} />
      {rows.some((r) => ["prepared", "failed"].includes(pipelineStage(r))) ? <BulkBar /> : null}
      {grouped.every((g) => g.rows.length === 0) && (rows.filter(tagged).length === listed.length || (filter !== "all" && activeGroup !== "needs-you")) ? (
        <EmptyState title={rows.length === 0 ? "Nothing queued yet." : "Nothing here."}>
          Pick roles on the <Link href="/jobs" className="underline">Jobs</Link> page, or paste a link above.
        </EmptyState>
      ) : (
        grouped
          .filter((g) => g.rows.length > 0)
          .map((g) => (
            <section key={g.group} aria-label={GROUP_LABELS[g.group]} className="flex flex-col gap-2">
              <h2 className="text-xs font-medium uppercase tracking-wider text-faint">{GROUP_LABELS[g.group]}</h2>
              <div className="rounded-xl border border-line bg-card">
                <MoreList className="flex flex-col divide-y divide-line" limit={g.group === "done" && filter === "all" ? 10 : g.rows.length} items={merged(g.rows)} />
              </div>
            </section>
          ))
      )}
      {filter === "all" || activeGroup === "needs-you" ? SHELVES.map(({ shelf, title, hint }) => {
        const shelved = rows.filter((r) => shelfFor(r) === shelf && tagged(r));
        return shelved.length === 0 ? null : (
          <details key={shelf} className="rounded-xl border border-line bg-card">
            <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 px-4 py-2">
              <h2 className="text-sm font-semibold">{title} <span className="font-mono">{shelved.length}</span></h2>
              <span className="text-[0.8125rem] text-muted">{hint}</span>
            </summary>
            <div className="border-t border-line">
              <MoreList className="flex flex-col divide-y divide-line" items={merged(shelved)} />
            </div>
          </details>
        );
      }) : null}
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
