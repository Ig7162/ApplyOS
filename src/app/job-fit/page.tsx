import { Suspense } from "react";
import { JobFitForm } from "@/components/job-fit/job-fit-form";
import { PageSkeleton } from "@/components/page-skeleton";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { db } from "@/db";
import { listPostingChoices } from "@/db/ats-mirror";
import { verifySession } from "@/lib/session";

async function JobFitContent({ searchParams }: { searchParams: PageProps<"/job-fit">["searchParams"] }) {
  const { userId } = await verifySession();
  const choices = await listPostingChoices(db, userId);
  const wanted = (await searchParams).application;
  const selected = choices.find((c) => c.applicationId === wanted)?.applicationId ?? "";
  return <JobFitForm choices={choices} selected={selected} />;
}

export default function JobFitPage({ searchParams }: PageProps<"/job-fit">) {
  return (
    <main className={pageClass}>
      <PageHeader title="Job fit" subtitle="How a quick recruiter skim might read your resume for one job, and the one change worth making. Nothing is saved." />
      <Suspense fallback={<PageSkeleton />}>
        <JobFitContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
