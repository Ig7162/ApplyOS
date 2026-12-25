import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { AskList } from "@/components/xray/ask-list";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { loadAskBoard } from "@/db/xray-ask";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

async function AskContent() {
  const { userId } = await verifySession();
  const board = await loadAskBoard(db, userId, reportKeyring());
  const demo = await loadDemo(db, userId);
  // The key only names the question to the server; everything shown is masked.
  const questions = board.ask.map((q) => ({
    key: q.key,
    ...demo.mask({
      label: q.label, input: q.input, options: q.options, seenBefore: q.seenBefore, ...(q.company ? { company: q.company } : {}),
      jobs: q.members.map((m) => m.company),
    }),
  }));
  const yours = demo.mask(board.yours);
  return (
    <main className={`${pageClass} max-w-2xl`}>
      <PageHeader
        title={questions.length === 0 ? "Nothing to answer" : `${plural(questions.length, "question")} for ${plural(board.applications, "job")}`}
        subtitle="Read from the forms before filling them. Answer once; ApplyOS uses it on each."
      />
      {questions.length === 0 ? <EmptyState title="Nothing is waiting on an answer"><Link href="/applications" className="tap underline">Applications</Link></EmptyState> : null}
      <AskList questions={questions} demo={demo.on} />
      {yours.length > 0 ? (
        <section aria-labelledby="yours-title" className="mt-4">
          <h2 id="yours-title" className="text-sm font-semibold">You&apos;ll do these yourself</h2>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line bg-card">
            {yours.map((q, i) => (
              <li key={i} className="px-4 py-3">
                <p className="break-words text-sm">{q.label}</p>
                <p className="text-xs text-muted">{q.reason} · {q.companies.join(", ")}</p>
                {q.fix ? <Link href={q.fix.href} className="tap text-sm text-link underline">{q.fix.field}</Link> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </main>
  );
}

export default function AskPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <AskContent />
    </Suspense>
  );
}
