import { Suspense } from "react";
import Link from "next/link";
import { AddApplicationForm } from "@/components/applications/add-application-form";
import { PageSkeleton } from "@/components/page-skeleton";
import { buttonClass } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { parseShare } from "@/domain/job-bridge";
import { verifySession } from "@/lib/session";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Target of the phone's share sheet (manifest `share_target`). Only fills the form: nothing is queued on arrival. */
async function ShareContent({ searchParams }: { searchParams: PageProps<"/share">["searchParams"] }) {
  await verifySession();
  const params = await searchParams;
  const shared = parseShare({ url: one(params.url), text: one(params.text), title: one(params.title) });
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 p-4 sm:p-8">
      <PageHeader title="Shared job" subtitle="Check the details, then queue it." actions={<Link href="/applications" className={buttonClass("ghost")}>Back to Applications</Link>} />
      {shared.url ? null : <p role="alert" className="rounded-[10px] bg-danger px-3 py-2 text-sm text-danger-ink">No link was shared. Paste one below.</p>}
      <AddApplicationForm key={shared.url} initialUrl={shared.url} initialCompany={shared.company} initialRole={shared.title} />
    </main>
  );
}

export default function SharePage({ searchParams }: PageProps<"/share">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ShareContent searchParams={searchParams} />
    </Suspense>
  );
}
