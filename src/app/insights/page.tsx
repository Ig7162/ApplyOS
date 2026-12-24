import Link from "next/link";
import { Suspense } from "react";
import { AssumptionsForm } from "@/components/insights/assumptions-form";
import { WeeklyChart } from "@/components/insights/weekly-chart";
import { PageSkeleton } from "@/components/page-skeleton";
import { CopyText } from "@/components/profile/copy-text";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { ProgressBar } from "@/components/ui/progress-bar";
import { StatCard } from "@/components/ui/stat-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getAnalytics, getShareableSummary } from "@/db/analytics";
import type { Rate } from "@/domain/analytics";
import { recentWeeks, shareText } from "@/domain/insights";
import { verifySession } from "@/lib/session";

const card = `${cardClass} flex flex-col gap-3`;
const h2 = "text-lg font-semibold";
const ATS: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday", other: "Other sites" };
const percent = (r: number) => Math.round(r * 100);

function Rates({ title, rows }: { title: string; rows: Array<Rate & { name: string }> }) {
  return (
    <section className={card}>
      <h2 className={h2}>{title}</h2>
      <ul className="flex flex-col gap-3 text-sm">
        {rows.map((r) => (
          <li key={r.name} className="flex flex-col gap-1">
            <span className="flex justify-between gap-2">
              <span className="font-medium">{r.name}</span>
              <span className="text-muted">{r.submitted} of {r.applications} submitted ({percent(r.rate)}%)</span>
            </span>
            <ProgressBar label={`${r.name} submission rate`} value={percent(r.rate)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

async function InsightsContent({ searchParams }: { searchParams: PageProps<"/insights">["searchParams"] }) {
  const { userId } = await verifySession();
  // Company names are read and shown only when the box was ticked for this view.
  const includeCompanies = (await searchParams).companies === "1";
  const [a, summary] = await Promise.all([getAnalytics(db, userId), getShareableSummary(db, userId, { includeCompanies })]);
  const note = "Numbers start with runs made after this update; older runs are approximate or missing.";

  if (a.totals.applications === 0) {
    return (
      <EmptyState title="No numbers yet.">
        {note} Queue a role from <Link href="/jobs" className="underline">Jobs</Link> to begin.
      </EmptyState>
    );
  }

  const time = a.timeSaved;
  const text = (await loadDemo(db, userId)).mask(shareText(summary));
  return (
    <>
      <p className="text-sm text-muted">
        {note}
        {a.fields.approximate > 0 ? ` Field counts for ${a.fields.approximate} older ${a.fields.approximate === 1 ? "application are" : "applications are"} approximate.` : ""}
      </p>

      <dl className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <StatCard label="Applications started" value={a.totals.applications} tone="active" />
        <StatCard label={`Submitted (${a.totals.submitted})`} value={`${percent(a.totals.rate)}%`} tone="submitted" />
        <StatCard label="Median run, minutes" value={a.medianRunMinutes ?? "—"} />
        <StatCard label="AI answers" value={a.aiAnswers} />
      </dl>

      <section className={card}>
        <h2 className={h2}>What came back</h2>
        <dl className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
          <StatCard label="Replies" value={a.outcomes.replied} tone="active" />
          <StatCard label="Interviews" value={a.outcomes.interviews} tone="active" />
          <StatCard label="Offers" value={a.outcomes.offers} tone="submitted" />
          <StatCard label="Rejections" value={a.outcomes.rejected} />
        </dl>
        <p className="text-sm text-muted">
          Only what you record with “Update status” on <Link href="/applications" className="underline">Applications</Link>. Email is not read yet.
        </p>
      </section>

      <section className={card}>
        <h2 className={h2}>Applications per week</h2>
        <WeeklyChart weeks={recentWeeks(a.weekly, new Date())} />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className={card}>
          <h2 className={h2}>Fields: automatic vs you</h2>
          {a.fields.autoPct === null ? (
            <p className="text-sm text-muted">No recorded fields yet.</p>
          ) : (
            <>
              <p className="font-heading text-3xl font-semibold">{a.fields.autoPct}% automatic</p>
              <ProgressBar label="Share of fields filled automatically" value={a.fields.autoPct} />
              <p className="text-sm text-muted">
                {a.fields.automatic} filled for you, {a.fields.byYou} by you, across {a.fields.measured} {a.fields.measured === 1 ? "application" : "applications"}.
              </p>
            </>
          )}
          {a.referrals ? (
            <p className="text-sm">Referral asks: {a.referrals.sent} sent, {a.referrals.replied} replied, {a.referrals.referred} referred you.</p>
          ) : null}
        </section>

        <section className={card}>
          <div className="flex items-center justify-between gap-2">
            <h2 className={h2}>Time saved</h2>
            <Badge variant="needs-you">Estimate</Badge>
          </div>
          <p className="font-heading text-3xl font-semibold">About {time.hoursSaved} hours</p>
          <p className="text-sm text-muted">
            {time.assumptions.description} Counted: {time.applicationsCounted} {time.applicationsCounted === 1 ? "application" : "applications"};
            by hand about {time.estimatedManualHours} h, your waiting time {time.yourHours} h.
          </p>
          <AssumptionsForm secondsPerField={time.assumptions.secondsPerField} overheadSeconds={time.assumptions.overheadSeconds} />
        </section>

        <Rates title="By application system" rows={a.byAts.map((r) => ({ ...r, name: ATS[r.ats] ?? r.ats }))} />
        <Rates title="By resume" rows={a.byResume.map((r) => ({ ...r, name: r.resume === "tailored" ? "Tailored resume" : "Original resume" }))} />
      </div>

      <section className={card} id="share">
        <h2 className={h2}>Shareable summary</h2>
        <p className="text-sm text-muted">Totals only. Nothing is posted anywhere; copy it yourself.</p>
        <form method="get" action="/insights#share" className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" name="companies" value="1" defaultChecked={includeCompanies} />
            Include company names
          </label>
          <button type="submit" className={buttonClass("secondary")}>Update summary</button>
        </form>
        <pre className="whitespace-pre-wrap break-words rounded-[10px] bg-soft p-4 font-sans text-sm">{text}</pre>
        <CopyText key={text} text={text} label="Copy summary" />
      </section>
    </>
  );
}

export default function InsightsPage({ searchParams }: PageProps<"/insights">) {
  return (
    <main className={pageClass}>
      <PageHeader title="Insights" subtitle="Your applications in numbers. Only you can see this page." />
      <Suspense fallback={<PageSkeleton />}>
        <InsightsContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
