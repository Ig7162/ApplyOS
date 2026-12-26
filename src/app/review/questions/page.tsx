import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { TopQuestionsForm } from "@/components/review/top-questions-form";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { db } from "@/db";
import { loadTopQuestions } from "@/db/handoff-killer";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

async function Questions({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const { userId } = await verifySession();
  const { saved } = await searchParams;
  const count = saved === undefined ? null : Number(saved);
  const questions = await loadTopQuestions(db, userId, reportKeyring());

  return (
    <main className={pageClass}>
      <PageHeader title="Questions stopping your runs" subtitle="From the last 30 days, across every site. Answer each one once." />
      {count === null ? null : (
        <p role="status" className="text-sm font-medium">
          {count > 0
            ? `${count === 1 ? "1 answer saved" : `${count} answers saved`}. Will be answered automatically from now on.`
            : "Nothing was saved. Fill in an answer, and leave out contact details."}
        </p>
      )}
      <TopQuestionsForm questions={questions} />
      <Link href="/review" className="tap self-start text-sm font-medium text-link underline">Back to Review</Link>
    </main>
  );
}

export default function QuestionsPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Questions searchParams={searchParams} />
    </Suspense>
  );
}
