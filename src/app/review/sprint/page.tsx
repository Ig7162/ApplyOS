import { Suspense } from "react";
import Link from "next/link";
import { PageSkeleton } from "@/components/page-skeleton";
import { SprintRunner } from "@/components/sprint/sprint-runner";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { db } from "@/db";
import { loadSprintSources } from "@/db/sprint";
import { buildSprint } from "@/domain/sprint";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

async function Sprint({ searchParams }: { searchParams: PageProps<"/review/sprint">["searchParams"] }) {
  const { userId } = await verifySession();
  const start = (await searchParams).start === "1";
  const sources = await loadSprintSources(db, userId, reportKeyring());
  const live = {
    cards: sources.cards.map((c) => c.id),
    apps: [...sources.ready, ...sources.closing].map((j) => j.applicationId),
  };
  return <SprintRunner fresh={buildSprint(sources)} live={live} start={start} />;
}

export default function SprintPage({ searchParams }: PageProps<"/review/sprint">) {
  return (
    <main className={`${pageClass} max-w-xl!`}>
      <PageHeader title="10 minutes" actions={<Link href="/review" className={buttonClass("ghost")}>Today</Link>} />
      <Suspense fallback={<PageSkeleton />}>
        <Sprint searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
