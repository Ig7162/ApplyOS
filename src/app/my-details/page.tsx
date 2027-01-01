import { Suspense } from "react";
import Link from "next/link";
import { z } from "zod";
import { DetailList } from "@/components/details/detail-list";
import { PageSkeleton } from "@/components/page-skeleton";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { db } from "@/db";
import { loadMyDetails } from "@/db/my-details";
import { verifySession } from "@/lib/session";

async function Details({ searchParams }: { searchParams: PageProps<"/my-details">["searchParams"] }) {
  const { userId } = await verifySession();
  const id = z.string().uuid().safeParse((await searchParams).job);
  const mine = await loadMyDetails(db, userId, id.success ? id.data : undefined);
  if (mine.demo) return <EmptyState title="Hidden in demo mode.">Turn demo mode off to copy your details.</EmptyState>;
  return (
    <>
      {mine.job ? <p className="break-words text-sm text-muted">{mine.job.company} · {mine.job.role}</p> : null}
      <div className="flex flex-wrap gap-2">
        {mine.hasResume ? <a href="/api/profile/resume-file" download className={buttonClass("primary")}>Download resume</a> : null}
        {mine.job ? <a href={mine.job.jobUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary")}>Open posting</a> : null}
      </div>
      {mine.rows.length > 0 ? (
        <DetailList rows={mine.rows} />
      ) : (
        <EmptyState title="Nothing to copy yet.">
          Add your details on your <Link href="/profile" className="underline">Profile</Link>.
        </EmptyState>
      )}
    </>
  );
}

export default function MyDetailsPage({ searchParams }: PageProps<"/my-details">) {
  return (
    <main className={`${pageClass} max-w-xl!`}>
      <PageHeader title="Copy my details" />
      <Suspense fallback={<PageSkeleton />}>
        <Details searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
