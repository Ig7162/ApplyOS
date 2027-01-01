import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { BulkApproval } from "@/components/workday/bulk-approval";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { verifySession } from "@/lib/session";
import { listWorkdayApprovals } from "@/lib/workday-approval";
import { usableVaultKeyring } from "@/lib/workday-crypto";

async function Accounts() {
  const { userId } = await verifySession();
  const demo = await loadDemo(db, userId);
  const items = demo.mask(await listWorkdayApprovals(db, userId));
  return (
    <main className={pageClass}>
      <PageHeader
        title="Workday accounts"
        subtitle="These employers need an account before you can apply."
        actions={<Link href="/review" className={buttonClass("ghost")}>Back to Today</Link>}
      />
      {items.length === 0 ? (
        <EmptyState title="No accounts are waiting for you." />
      ) : (
        <BulkApproval items={items} canCreate={usableVaultKeyring() !== null} demo={demo.on} />
      )}
    </main>
  );
}

export default function WorkdayAccountsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Accounts />
    </Suspense>
  );
}
