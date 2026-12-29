import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs } from "@/components/ui/link-tabs";
import { pageClass } from "@/components/ui/page";
import Link from "next/link";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { BatchCardBody } from "@/components/review/batch-card";
import { BatchDeck } from "@/components/review/batch-deck";
import { DeckBanner } from "@/components/review/deck-banner";
import { db } from "@/db";
import { getBatch } from "@/db/batch-review";
import { loadDemo } from "@/db/demo-mode";
import { loadChanges } from "@/lib/changes-load";
import { loadProofViews } from "@/lib/proof-load";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

type SearchParams = Promise<{ sort?: string | string[] }>;

async function BatchContent({ searchParams }: { searchParams: SearchParams }) {
  const { userId } = await verifySession();
  const now = new Date();
  const asked = (await searchParams).sort;
  const batch = await getBatch(db, userId, reportKeyring(), now, asked === "morning" || asked === "oldest" ? asked : undefined);
  const { total, sort } = batch;
  const demo = await loadDemo(db, userId);
  const cards = demo.mask(batch.cards);
  const changes = demo.on ? new Map() : new Map(await Promise.all(batch.cards.map(async (c) => [c.id, await loadChanges(db, userId, c.id, c.report, reportKeyring())] as const)));
  const proofs = demo.mask(await loadProofViews(db, userId, cards.map((c) => c.id), { demo: demo.on }));

  return (
    <main className={`${pageClass} !max-w-3xl`}>
      <PageHeader title="Batch review" subtitle="One filled form at a time." actions={<Link href="/review" className={buttonClass("secondary")}>Back to Review</Link>} />
      <AutoRefresh active intervalMs={10_000} />
      <LinkTabs label="Order" active={sort} tabs={SORTS}>
        {total > cards.length ? <p className="text-xs text-muted">{cards.length} of {total} are loaded.</p> : null}
        <BatchDeck
          key={sort}
          cards={cards.map((c) => ({ id: c.id, kind: c.kind, name: `${c.role} at ${c.company}`, body: <BatchCardBody card={{ ...c, changes: changes.get(c.id) ?? null }} now={now} proof={proofs.get(c.id)} demo={demo.on} /> }))}
        />
      </LinkTabs>
      <DeckBanner userId={userId} />
    </main>
  );
}

const SORTS = [
  { id: "morning", label: "Best first", href: "/review/batch?sort=morning" },
  { id: "oldest", label: "Oldest first", href: "/review/batch?sort=oldest" },
];

export default function BatchReviewPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <BatchContent searchParams={searchParams} />
    </Suspense>
  );
}
