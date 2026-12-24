import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import Link from "next/link";
import { Suspense } from "react";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { PageSkeleton } from "@/components/page-skeleton";
import { BatchCardBody } from "@/components/review/batch-card";
import { BatchDeck } from "@/components/review/batch-deck";
import { db } from "@/db";
import { getBatch } from "@/db/batch-review";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

async function BatchContent() {
  const { userId } = await verifySession();
  const now = new Date();
  const { cards, total } = await getBatch(db, userId, reportKeyring(), now);

  return (
    <main className={`${pageClass} !max-w-3xl`}>
      <PageHeader title="Batch review" actions={<Link href="/review" className={buttonClass("secondary")}>Back to Review</Link>} />
      <AutoRefresh active intervalMs={10_000} />
      {total > cards.length ? <p className="text-xs text-muted">The {cards.length} oldest of {total} are loaded.</p> : null}
      <BatchDeck
        cards={cards.map((c) => ({ id: c.id, kind: c.kind, name: `${c.role} at ${c.company}`, body: <BatchCardBody card={c} now={now} /> }))}
      />
    </main>
  );
}

export default function BatchReviewPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <BatchContent />
    </Suspense>
  );
}
