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
import { Explain, FeatureCard } from "@/components/ui/feature-card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { ProgressBar } from "@/components/ui/progress-bar";
import { StatCard } from "@/components/ui/stat-card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getAnalytics, getShareableSummary } from "@/db/analytics";
import type { Rate } from "@/domain/analytics";
import { recentWeeks, shareText } from "@/domain/insights";
import { listSiteOutcomes } from "@/db/site-readiness";
import { siteList, type Readiness } from "@/domain/site-readiness";
import { verifySession } from "@/lib/session";

const card = `${cardClass} flex flex-col gap-3`;
const h2 = "font-sans text-sm font-semibold";
const ATS: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday", other: "Other sites" };
const VERDICT: Readonly<Record<Readiness, string>> = { ready: "Ready", unproven: "Still learning", not_ready: "Not ready yet" };
const percent = (r: number) => Math.round(r * 100);

function Rates({ title, rows }: { title: string; rows: Array<Rate & { name: string }> }) {
  return (
    <FeatureCard collapsible title={title} status="Submission rate">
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
    </FeatureCard>
  );
}

async function InsightsContent({ searchParams }: { searchParams: PageProps<"/insights">["searchParams"] }) {
  const { userId } = await verifySession();
  // Company names are read and shown only when the box was ticked for this view.
  const includeCompanies = (await searchParams).companies === "1";
  const [a, summary] = await Promise.all([getAnalytics(db, userId), getShareableSummary(db, userId, { includeCompanies })]);
  const note = "Numbers come from the runs ApplyOS has recorded; older runs are approximate or missing.";

  if (a.totals.applications === 0) {
    return (
      <EmptyState title="No numbers yet.">
        <p>Submit your first application to see numbers.</p>
        <Link href="/jobs" className={buttonClass("secondary", "mt-3")}>Find jobs</Link>
      </EmptyState>
    );
  }

  const time = a.timeSaved;
  const demo = await loadDemo(db, userId);
  const text = demo.mask(shareText(summary));
  const now = new Date();
  const sites = demo.mask(siteList(await listSiteOutcomes(db, userId, now), now));
  return (
    <>
      <dl className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <StatCard label="Applications started" value={a.totals.applications} />
        <StatCard label={`Submitted (${a.totals.submitted})`} value={`${percent(a.totals.rate)}%`} />
        <StatCard label="Median run, minutes" value={a.medianRunMinutes ?? "Not enough data yet"} />
        <StatCard label="AI answers" value={a.aiAnswers} />
      </dl>

      <section className="flex flex-col gap-3">
        <h2 className={h2}>What came back</h2>
        <dl className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
          <StatCard label="Replies" value={a.outcomes.replied} />
          <StatCard label="Interviews" value={a.outcomes.interviews} />
          <StatCard label="Offers" value={a.outcomes.offers} />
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

      <div className="grid items-start gap-6 lg:grid-cols-2">
        <FeatureCard collapsible title="Fields: automatic vs you" status={a.fields.autoPct === null ? "No recorded fields yet" : `${a.fields.autoPct}% automatic`}>
          {a.fields.autoPct === null ? null : (
            <>
              <ProgressBar label="Share of fields filled automatically" value={a.fields.autoPct} />
              <p className="text-sm text-muted">
                {a.fields.automatic} filled for you, {a.fields.byYou} by you, across {a.fields.measured} {a.fields.measured === 1 ? "application" : "applications"}.
              </p>
            </>
          )}
          {a.referrals ? (
            <p className="text-sm">Referral asks: {a.referrals.sent} sent, {a.referrals.replied} replied, {a.referrals.referred} referred you.</p>
          ) : null}
        </FeatureCard>

        <FeatureCard collapsible title="Time saved" status={`About ${time.hoursSaved} hours`} badge={<Badge variant="needs-you">Estimate</Badge>}>
          <p className="text-sm text-muted">
            {time.assumptions.description} Counted: {time.applicationsCounted} {time.applicationsCounted === 1 ? "application" : "applications"};
            by hand about {time.estimatedManualHours} h, your waiting time {time.yourHours} h.
          </p>
          <AssumptionsForm secondsPerField={time.assumptions.secondsPerField} overheadSeconds={time.assumptions.overheadSeconds} />
        </FeatureCard>

        <Rates title="By application system" rows={a.byAts.map((r) => ({ ...r, name: ATS[r.ats] ?? r.ats }))} />
        <Rates title="By resume" rows={a.byResume.map((r) => ({ ...r, name: r.resume === "tailored" ? "Tailored resume" : "Original resume" }))} />
      </div>

      {sites.length > 0 ? (
        <FeatureCard collapsible title="Sites" status={`${sites.length} ${sites.length === 1 ? "site" : "sites"} tried`}>
          <ul className="flex flex-col divide-y divide-line text-sm">
            {sites.map((s) => (
              <li key={s.family} className="flex flex-wrap justify-between gap-x-3 py-2">
                <span className="break-all font-medium">{s.family}</span>
                <span className="text-muted">Finished {s.finished} of {s.total} · {VERDICT[s.verdict]}</span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted">New jobs on a site marked “Not ready yet” wait in your queue until you run them or ApplyOS improves.</p>
        </FeatureCard>
      ) : null}

      <FeatureCard collapsible defaultOpen={includeCompanies} id="share" title="Shareable summary" status="Totals only · nothing is posted; copy it yourself">
        <form method="get" action="/insights#share" className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" name="companies" value="1" defaultChecked={includeCompanies} />
            Include company names
          </label>
          <button type="submit" className={buttonClass("secondary")}>Update summary</button>
        </form>
        <pre className="whitespace-pre-wrap break-words rounded-[10px] bg-soft p-4 font-sans text-sm">{text}</pre>
        <CopyText key={text} text={text} label="Copy summary" />
      </FeatureCard>
      <Explain label="About these numbers">
        <p>
          {note}
          {a.fields.approximate > 0 ? ` Field counts for ${a.fields.approximate} older ${a.fields.approximate === 1 ? "application are" : "applications are"} approximate.` : ""}
        </p>
      </Explain>
    </>
  );
}

export default function InsightsPage({ searchParams }: PageProps<"/insights">) {
  return (
    <main className={pageClass}>
      <PageHeader title="Insights" subtitle="Your applications in numbers. Only you can see this." />
      <Suspense fallback={<PageSkeleton />}>
        <InsightsContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
