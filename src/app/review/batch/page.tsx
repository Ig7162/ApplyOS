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
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Batch review</h1>
        <Link href="/review" className="tap text-sm underline">Back to Review</Link>
      </header>
      <AutoRefresh active intervalMs={10_000} />
      {total > cards.length ? <p className="text-xs text-zinc-500">The {cards.length} oldest of {total} are loaded.</p> : null}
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
