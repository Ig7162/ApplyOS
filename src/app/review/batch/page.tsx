import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { LinkTabs } from "@/components/ui/link-tabs";
import { pageClass } from "@/components/ui/page";
import Link from "next/link";
import { DiscardedNotice } from "@/components/applications/discarded-notice";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { BatchCardBody } from "@/components/review/batch-card";
import { BatchDeck } from "@/components/review/batch-deck";
import { FillingAgain } from "@/components/review/filling-again";
import { DeckBanner } from "@/components/review/deck-banner";
import { db } from "@/db";
import { listRefilling } from "@/db/approve";
import { getBatch } from "@/db/batch-review";
import { loadDemo } from "@/db/demo-mode";
import { mayApprove } from "@/domain/approve-form";
import { loadChanges } from "@/lib/changes-load";
import { loadProofViews } from "@/lib/proof-load";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

type SearchParams = Promise<{ sort?: string | string[]; ready?: string | string[] }>;

async function BatchContent({ searchParams }: { searchParams: SearchParams }) {
  const { userId } = await verifySession();
  const now = new Date();
  const { sort: asked, ready } = await searchParams;
  const readyOnly = ready === "1";
  const batch = await getBatch(db, userId, reportKeyring(), now, asked === "morning" || asked === "oldest" ? asked : undefined, { readyOnly });
  const { total, ready: readyCount, sort } = batch;
  const demo = await loadDemo(db, userId);
  const cards = demo.mask(batch.cards);
  const changes = demo.on ? new Map() : new Map(await Promise.all(batch.cards.map(async (c) => [c.id, await loadChanges(db, userId, c.id, c.report, reportKeyring())] as const)));
  const proofs = demo.mask(await loadProofViews(db, userId, cards.map((c) => c.id), { demo: demo.on }));

  const refilling = demo.mask(await listRefilling(db, userId));

  return (
    <main className={`${pageClass} !max-w-3xl`}>
      <PageHeader title="Batch review" subtitle={readyOnly
        ? `${total} ${total === 1 ? "form" : "forms"} ready to submit, one at a time.`
        : `${total} filled ${total === 1 ? "form" : "forms"}, ${readyCount} of them ready to submit. One at a time.`} actions={<Link href="/review" className={buttonClass("secondary")}>Back to Review</Link>} />
      <AutoRefresh active intervalMs={10_000} />
      <FillingAgain companies={refilling.map((x) => x.company)} />
      <LinkTabs label="Order" active={sort} tabs={sortTabs(readyOnly)}>
        {total > cards.length ? <p className="text-xs text-muted">Showing the first {cards.length} of {total}. The rest appear as you deal with these.</p> : null}
        <BatchDeck
          key={`${sort}:${readyOnly}`}
          cards={cards.map((c) => ({
            id: c.id, name: `${c.role} at ${c.company}`, company: c.company,
            lead: c.kind === "waiting"
              ? { kind: "submit" as const }
              : c.prepared && c.prepared.needs.length > 0
                ? { kind: "answer" as const }
                // Only what can be compared after the refill: the answers must be stored and readable.
                : c.prepared && !demo.on && mayApprove({ ...c.prepared, postingClosed: c.postingClosed }) && c.report?.readable && c.report.valuesStored
                  ? { kind: "approve" as const, savedAt: c.report.savedAt.toISOString() }
                  : { kind: "open" as const },
            body: <BatchCardBody card={{ ...c, changes: changes.get(c.id) ?? null }} now={now} proof={proofs.get(c.id)} demo={demo.on} />,
          }))}
        />
      </LinkTabs>
      <DiscardedNotice userId={userId} />
      <DeckBanner userId={userId} />
    </main>
  );
}

const sortTabs = (readyOnly: boolean) =>
  [
    { id: "morning", label: "Best first" },
    { id: "oldest", label: "Oldest first" },
  ].map((t) => ({ ...t, href: `/review/batch?sort=${t.id}${readyOnly ? "&ready=1" : ""}` }));

export default function BatchReviewPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <BatchContent searchParams={searchParams} />
    </Suspense>
  );
}
