import Link from "next/link";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { BulkApproval } from "@/components/workday/bulk-approval";
import { SignInAll } from "@/components/workday/sign-in-all";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { verifySession } from "@/lib/session";
import { ACCOUNT_NEED } from "@/domain/workday-account";
import { listWorkdayApprovals } from "@/lib/workday-approval";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { listSavedSignIns } from "@/lib/workday-sign-in";

const liveHref = (applicationId: string) => `/applications/${applicationId}/live` as const;

async function Accounts() {
  const { userId } = await verifySession();
  const demo = await loadDemo(db, userId);
  const items = demo.mask(await listWorkdayApprovals(db, userId));
  const saved = demo.mask(await listSavedSignIns(db, userId));
  const ready = saved.filter((e) => e.canStart).length;
  return (
    <main className={pageClass}>
      <AutoRefresh active={saved.length > 0} intervalMs={10_000} />
      <PageHeader title="Workday accounts" actions={<Link href="/review" className={buttonClass("ghost")}>Back to Today</Link>} />
      {items.length === 0 && saved.length === 0 ? <EmptyState title="No accounts are waiting for you." /> : null}
      <section aria-labelledby="saved-title" className="flex max-w-3xl flex-col gap-2">
        {saved.length > 0 ? <h2 id="saved-title" className="text-base font-semibold">Accounts already saved</h2> : <span id="saved-title" />}
        <SignInAll count={usableVaultKeyring() ? ready : 0} demo={demo.on} />
        {saved.length > 0 ? (
          <ul className="divide-y divide-line rounded-xl border border-line bg-card">
            {saved.map((e) => (
              <li key={e.tenantHost} className="flex flex-col gap-1 px-3 py-2.5 sm:px-4">
                <span className="text-sm font-medium">{e.company}</span>
                <span className="text-[0.8125rem] text-warn-ink">{e.going ? "Filling now; the rest follow once it signs in" : ACCOUNT_NEED[e.status]}</span>
                <span className="break-words text-xs text-muted">{e.tenantHost}</span>
                <span className="flex flex-wrap gap-x-3">
                  {e.jobs.map((job) => (
                    <Link key={job.applicationId} href={liveHref(job.applicationId)} className="tap text-xs text-link underline">{job.role}</Link>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      {items.length > 0 ? (
        <section aria-labelledby="create-title" className="flex max-w-3xl flex-col gap-2">
          <h2 id="create-title" className="text-base font-semibold">Accounts to create</h2>
          <p className="text-sm text-muted">These employers need an account before you can apply.</p>
          <BulkApproval items={items} canCreate={usableVaultKeyring() !== null} demo={demo.on} />
        </section>
      ) : null}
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
