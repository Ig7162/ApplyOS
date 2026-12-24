import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { CompanyPlanForm, MakePlanForm } from "@/components/skills/plan-forms";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { db } from "@/db";
import { listCompanyChoices } from "@/db/skill-companies";
import { listPlans, loadSkillGaps, MATCH_WINDOW_DAYS } from "@/db/skill-plans";
import { GOOD_FIT } from "@/domain/skill-gaps";
import { verifySession } from "@/lib/session";

const STATUS = { PLANNED: "Planned", IN_PROGRESS: "In progress", DONE: "Done", DROPPED: "Dropped" } as const;

async function SkillsContent({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { userId } = await verifySession();
  const [report, plans, companies] = await Promise.all([loadSkillGaps(db, userId, new Date()), listPlans(db, userId), listCompanyChoices(db, userId)]);
  // From an application's Job fit panel. Its company may be listed under a newer application.
  const { application, company } = await searchParams;
  const wanted = companies.find((c) => c.ref === `app:${String(application)}` || c.company === company);
  const choices = companies.map((c) => (c === wanted && typeof application === "string" ? { ...c, ref: `app:${application}` } : c));
  const selected = wanted && typeof application === "string" ? `app:${application}` : (wanted?.ref ?? "");
  const planFor = new Map(plans.map((p) => [p.skill, p]));
  return (
    <>
      {!report ? (
        <EmptyState title="Add your resume first">
          Fill in your <Link href="/profile" className="text-link underline">profile</Link> so ApplyOS knows what you already have.
        </EmptyState>
      ) : report.gaps.length === 0 ? (
        <EmptyState title="No gaps to show">
          No technology your good matches ask for is missing from your profile. Postings without readable text are not counted.
        </EmptyState>
      ) : (
        <ul className="grid gap-4 md:grid-cols-3">
          {report.gaps.map((g) => {
            const plan = planFor.get(g.skill);
            return (
              <li key={g.skill} className={`${cardClass} flex flex-col gap-3`}>
                <h2 className="text-lg font-semibold">{g.skill}</h2>
                <p className="text-sm text-muted">
                  Appears in {g.inGood} of your good matches; {g.becomeStrong} would become strong fits.
                </p>
                {plan ? (
                  <Link href={`/skills/${plan.id}`} className="tap text-sm text-link underline">Open your plan</Link>
                ) : (
                  <MakePlanForm skill={g.skill} />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {report ? (
        <p className="text-sm text-muted">
          Good = fit {GOOD_FIT} or higher, strong = {report.threshold} or higher, over your open matches from the last {MATCH_WINDOW_DAYS} days.
        </p>
      ) : null}
      {report && choices.length > 0 ? (
        <section id="company" aria-labelledby="company-title" className={`${cardClass} flex flex-col gap-3`}>
          <h2 id="company-title" className="text-lg font-semibold">Build it for a company</h2>
          <p className="text-sm text-muted">A project near what they build, from the brief or posting already saved.</p>
          <CompanyPlanForm choices={choices} skills={report.gaps.map((g) => g.skill)} selected={selected} />
        </section>
      ) : null}
      {plans.length > 0 ? (
        <section aria-labelledby="plans" className={cardClass}>
          <h2 id="plans" className="text-lg font-semibold">Your plans</h2>
          <ul className="mt-2">
            {plans.map((p) => (
              <li key={p.id}>
                <Link href={`/skills/${p.id}`} className="tap text-sm text-link underline">{p.skill}: {p.plan.idea.title}</Link>
                <span className="ml-2 text-sm text-muted">{STATUS[p.status]}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export default function SkillsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <main className={pageClass}>
      <PageHeader title="Skills" subtitle="What blocks the most good jobs, and a weekend project to earn it." />
      <Suspense fallback={<PageSkeleton />}>
        <SkillsContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
