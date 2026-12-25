import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { dropPlanAction } from "@/app/skills/actions";
import { PageSkeleton } from "@/components/page-skeleton";
import { Checklist, FinishForm, QueueBestForm, RepoForm } from "@/components/skills/plan-forms";
import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FeatureCard } from "@/components/ui/feature-card";
import { cardClass } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { DemoNote } from "@/components/demo/demo-note";
import { bestToQueue, getPlan, reaimMatches } from "@/db/skill-plans";
import { verifySession } from "@/lib/session";

async function PlanContent({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse((await params).id);
  const plan = id.success ? await getPlan(db, userId, id.data) : null;
  if (!plan || plan.status === "DROPPED") notFound();
  const demo = await loadDemo(db, userId);
  const { idea, source, checked, company } = plan.plan;
  const done = plan.status === "DONE";
  const better = done ? await reaimMatches(db, userId, plan.skill, new Date()) : [];
  const best = bestToQueue(better);
  return (
    <>
      <PageHeader
        eyebrow={<Link href="/skills" className="tap text-link underline">Skills</Link>}
        title={idea.title}
        subtitle={`${plan.skill}${company ? ` · for ${company.name}` : ""} · ${source === "ai" ? "written by AI" : "standard plan"}`}
        // The starter carries the user's own name.
        actions={
          demo.on ? null : (
            // A plain GET: the README names the company only when the box is ticked.
            <form action={`/skills/${plan.id}/starter`} className="flex flex-col items-start gap-1">
              {company ? (
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" name="mention" value="1" className="size-5 shrink-0" />
                  Say in the README it was built to explore {company.name}&apos;s problem space
                </label>
              ) : null}
              <button type="submit" className={buttonClass("secondary")}>Download starter</button>
            </form>
          )
        }
      />
      {done ? (
        <section aria-labelledby="reaim" className={`${cardClass} flex flex-col gap-3`}>
          <h2 id="reaim" className="text-lg font-semibold">{better.length} {better.length === 1 ? "match now fits" : "matches now fit"} better</h2>
          <ul className="text-sm">
            {better.slice(0, 10).map((m) => (
              <li key={m.matchId} className="break-words py-1">
                {m.title}, {m.company} <span className="text-muted">({m.before} to {m.after})</span>
              </li>
            ))}
          </ul>
          <QueueBestForm id={plan.id} count={best.length} />
        </section>
      ) : null}
      <section className={`${cardClass} flex flex-col gap-4`}>
        <p className="break-words text-sm">{idea.goal}</p>
        <Checklist id={plan.id} steps={idea.steps} checked={checked} locked={done} />
        <div>
          <h2 className="text-base font-semibold">The finished repo has</h2>
          <ul className="list-disc pl-5 text-sm">
            {idea.repoContents.map((c, i) => <li key={i} className="break-words">{c}</li>)}
          </ul>
        </div>
        <div>
          <h2 className="text-base font-semibold">Demo</h2>
          <p className="break-words text-sm">{idea.demo}</p>
        </div>
        {demo.on ? <DemoNote>the repository link is hidden.</DemoNote> : <RepoForm id={plan.id} repoUrl={plan.repoUrl} />}
      </section>
      {done ? null : (
        <>
          <FeatureCard collapsible id="finish" title="Finished? Add it to your profile" status={`${plan.skill} counts only once you describe what you built`}>
            <p className="text-sm text-muted">
              {plan.skill} is added to your profile only through what you write here. It shows up in tailored resumes as your project.
            </p>
            <FinishForm id={plan.id} skill={plan.skill} />
          </FeatureCard>
          <form action={dropPlanAction}>
            <input type="hidden" name="id" value={plan.id} />
            <ConfirmButton message="Drop this plan? Your ticked steps are lost." className={buttonClass("danger")}>Drop this plan</ConfirmButton>
          </form>
        </>
      )}
    </>
  );
}

export default function PlanPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main className={pageClass}>
      <Suspense fallback={<PageSkeleton />}>
        <PlanContent params={params} />
      </Suspense>
    </main>
  );
}
