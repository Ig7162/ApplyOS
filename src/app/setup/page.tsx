import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { NewQuestionRow } from "@/components/setup/new-question";
import { QuestionRow } from "@/components/setup/question-row";
import { PastEmployers } from "@/components/setup/past-employers";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass, pillClass } from "@/components/ui/page";
import { ProgressBar } from "@/components/ui/progress-bar";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { loadTopQuestions } from "@/db/handoff-killer";
import { listLearnedAnswers } from "@/db/learned-answers";
import { listBank } from "@/db/question-bank";
import { loadSetupView } from "@/db/setup-answers";
import { employerKey } from "@/domain/employer-details";
import { catalogIdFor, profileLink } from "@/domain/setup-catalog";
import { setupOverview } from "@/domain/setup-overview";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";
import { unlinkQuestionAction } from "./actions";

async function Setup({ searchParams }: { searchParams: Promise<{ g?: string }> }) {
  const { userId } = await verifySession();
  const { g } = await searchParams;
  const keyring = reportKeyring();
  const demo = await loadDemo(db, userId);
  const [view, bank, top, learned] = await Promise.all([
    loadSetupView(db, userId, keyring),
    listBank(db, userId),
    loadTopQuestions(db, userId, keyring),
    listLearnedAnswers(db, userId),
  ]);
  const stoppedByCatalog = new Map<string, number>();
  for (const q of top) {
    const id = catalogIdFor({ label: q.label, kind: q.mode === "answer" ? q.kind : "text", required: true });
    if (id) stoppedByCatalog.set(id, Math.max(stoppedByCatalog.get(id) ?? 0, q.applicationIds.length));
  }
  const overview = setupOverview({
    sources: view.sources, bank, stoppedByCatalog, learned: new Set(learned.map((a) => a.labelKey)), group: g, now: new Date(),
  });
  const at = overview.groups.findIndex((x) => x.id === overview.current);
  const group = overview.groups[at];
  const previous = overview.groups[at - 1];
  const next = overview.groups[at + 1];
  const href = (id: string) => `/setup?g=${id}`;
  const jump = (more: boolean) =>
    overview.groups.filter((x) => x.more === more).map((x) => (
      <Link key={x.id} href={href(x.id)} aria-current={x.id === overview.current} className={pillClass}>
        {x.title}
        <span className="font-mono text-xs tabular-nums text-faint">{x.open > 0 ? `${x.open} left` : "done"}</span>
      </Link>
    ));

  return (
    <main className={pageClass}>
      <PageHeader
        title="Never ask me again"
        subtitle={`${overview.answered} of ${overview.total} answered. Skip anything: an unset question is left to you, never guessed.`}
        actions={<Link href="/setup/permissions" className={buttonClass("ghost")}>Permissions</Link>}
      />
      <ProgressBar label="Questions answered" value={(overview.answered / overview.total) * 100} />

      {view.hasProfile ? null : (
        <p className="rounded-lg bg-warn p-4 text-sm text-warn-ink">
          Add your name and email to <Link href="/profile" className="font-medium underline">your profile</Link> first. Some answers are saved there.
        </p>
      )}
      {view.unreadable ? (
        <p role="alert" className="rounded-lg bg-warn p-4 text-sm text-warn-ink">A saved private answer can&apos;t be read with the current encryption key. Answer it again.</p>
      ) : null}

      {group ? (
        <section aria-labelledby="group-title" className="flex max-w-2xl flex-col gap-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="group-title" className="text-base font-semibold">{group.title}</h2>
            <span className="font-mono text-xs tabular-nums text-faint">{at + 1} / {overview.groups.length}</span>
          </div>
          {demo.on ? (
            <ul className="divide-y divide-line rounded-xl border border-line bg-card">
              {group.rows.map((r) => (
                <li key={r.entry.id} className="p-4 text-sm">
                  <p className="font-medium">{r.entry.question}</p>
                  <p className="mt-1 text-muted">{r.text === null ? "Not set" : "Saved (hidden in demo mode)"}</p>
                </li>
              ))}
            </ul>
          ) : (
            <ul key={group.id} className="divide-y divide-line rounded-xl border border-line bg-card">
              {group.rows.map((r) => (
                <QuestionRow
                  key={r.entry.id}
                  entry={{ id: r.entry.id, question: r.entry.question, help: r.entry.help, input: r.entry.input, options: r.entry.options }}
                  values={r.saved?.values ?? null}
                  fromProfile={r.saved?.fromProfile ?? false}
                  none={r.saved?.none ?? false}
                  github={Boolean(profileLink("githubUrl", view.sources.resume) ?? view.sources.facts.githubUrl)}
                  stopped={r.stopped}
                />
              ))}
            </ul>
          )}
          <div className="flex justify-between gap-3">
            {previous ? <Link href={href(previous.id)} className={buttonClass("ghost")}>Back</Link> : <span />}
            {next ? <Link href={href(next.id)} className={buttonClass("primary")}>Next</Link> : <Link href="/review" className={buttonClass("primary")}>Done</Link>}
          </div>
        </section>
      ) : null}

      <details className="max-w-2xl">
        <summary className="tap flex min-h-11 cursor-pointer items-center text-sm font-medium">All sections</summary>
        <nav aria-label="Sections" className="flex flex-col gap-3 pt-2">
          <div className="flex flex-wrap gap-2">{jump(false)}</div>
          <h3 className="text-[0.8125rem] font-medium text-muted">More (asked less often)</h3>
          <div className="flex flex-wrap gap-2">{jump(true)}</div>
        </nav>
      </details>

      {(view.sources.resume?.work.length ?? 0) > 0 ? (
        <PastEmployers
          demo={demo.on}
          jobs={demo.mask(
            (view.sources.resume?.work ?? []).map((job) => {
              const key = employerKey(job);
              // Nothing saved is sent to the browser in demo mode.
              return { key, company: job.company, title: job.title, saved: demo.on ? undefined : view.facts.employers.find((e) => e.key === key) };
            }),
          )}
        />
      ) : null}

      {overview.newQuestions.length > 0 ? (
        <details className="max-w-2xl border-t border-line pt-2">
          <summary className="tap flex min-h-11 cursor-pointer items-center text-sm font-medium">
            {overview.newQuestions.length === 1 ? "1 new question from your runs" : `${overview.newQuestions.length} new questions from your runs`}
          </summary>
          <ul className="divide-y divide-line">
            {demo.mask(overview.newQuestions).map((q) =>
              demo.on ? <li key={q.id} className="py-3 text-sm">{q.label}</li> : <NewQuestionRow key={q.id} question={q} />,
            )}
          </ul>
        </details>
      ) : null}

      {overview.linked.length > 0 ? (
        <details className="max-w-2xl border-t border-line pt-2">
          <summary className="tap flex min-h-11 cursor-pointer items-center text-sm font-medium">Other wordings recognised ({overview.linked.length})</summary>
          <ul className="divide-y divide-line">
            {demo.mask(overview.linked).map((w) => (
              <li key={w.id} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                <div className="min-w-0 text-sm">
                  <p className="break-words font-medium">{w.label}</p>
                  <p className="text-[0.8125rem] text-muted">Answered as: {w.question}</p>
                </div>
                <form action={unlinkQuestionAction}>
                  <input type="hidden" name="id" value={w.id} />
                  <button type="submit" className={buttonClass("ghost", "shrink-0")}>This isn&apos;t the same question</button>
                </form>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </main>
  );
}

export default function SetupPage({ searchParams }: { searchParams: Promise<{ g?: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Setup searchParams={searchParams} />
    </Suspense>
  );
}
