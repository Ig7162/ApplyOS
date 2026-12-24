import Link from "next/link";
import { Suspense } from "react";
import { KeywordForm } from "@/components/ats/keyword-form";
import { Checklist, ParsedFields, SeenText } from "@/components/ats/report-view";
import { PageSkeleton } from "@/components/page-skeleton";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass, pillClass } from "@/components/ui/page";
import { db } from "@/db";
import { listPostingChoices, listResumeSources } from "@/db/ats-mirror";
import { loadDemo } from "@/db/demo-mode";
import { demoAtsReport } from "@/lib/demo-ats";
import { analyzeResume } from "@/domain/ats-mirror";
import { loadResume } from "@/lib/ats-mirror-load";
import { verifySession } from "@/lib/session";
import { getStorage } from "@/lib/storage-server";

async function MirrorContent({ searchParams }: { searchParams: PageProps<"/ats-mirror">["searchParams"] }) {
  const { userId } = await verifySession();
  const [sources, choices] = await Promise.all([listResumeSources(db, userId), listPostingChoices(db, userId)]);
  if (sources.length === 0) {
    return (
      <EmptyState title="No resume to check yet.">
        Upload one on your <Link href="/profile" className="underline">Profile</Link>.
      </EmptyState>
    );
  }
  const wanted = (await searchParams).source;
  const selected = sources.find((s) => s.id === wanted) ?? sources[0];
  const loaded = await loadResume(db, getStorage(), userId, selected.id);
  const demo = await loadDemo(db, userId);

  return (
    <>
      {sources.length > 1 ? (
        <nav aria-label="Resume to check" className="flex flex-wrap gap-2">
          {sources.map((s) => (
            <Link key={s.id} href={`/ats-mirror?source=${s.id}`} aria-current={s.id === selected.id ? "true" : undefined} className={pillClass}>
              {demo.mask(s.label)}
            </Link>
          ))}
        </nav>
      ) : null}
      {loaded.ok ? (
        <Report report={demoAtsReport(demo, analyzeResume(loaded.resume))} />
      ) : (
        <EmptyState title="This file could not be read.">It may be damaged or password protected. Try uploading a fresh PDF.</EmptyState>
      )}
      {loaded.ok ? (
        <section className={`${cardClass} flex flex-col gap-3`} aria-labelledby="ats-keywords">
          <h2 id="ats-keywords" className="text-lg font-semibold">Keyword check</h2>
          <p className="text-sm text-muted">Technology names only. Soft skills and other requirements are not checked.</p>
          <KeywordForm key={selected.id} source={selected.id} choices={choices} />
        </section>
      ) : null}
    </>
  );
}

function Report({ report }: { report: ReturnType<typeof analyzeResume> }) {
  return (
    <>
      <Checklist checks={report.checks} />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <SeenText lines={report.lines} />
        <ParsedFields report={report} />
      </div>
    </>
  );
}

export default function AtsMirrorPage({ searchParams }: PageProps<"/ats-mirror">) {
  return (
    <main className={pageClass}>
      <PageHeader
        title="ATS mirror"
        subtitle="How a resume parser is likely to read your file. No one can see a particular company's parser, so this imitates common behaviour. Nothing is saved or sent anywhere."
      />
      <Suspense fallback={<PageSkeleton />}>
        <MirrorContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
