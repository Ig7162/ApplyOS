import { Suspense } from "react";
import Link from "next/link";
import { AddApplicationForm } from "@/components/applications/add-application-form";
import { PageSkeleton } from "@/components/page-skeleton";
import { parseShare } from "@/domain/job-bridge";
import { verifySession } from "@/lib/session";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Target of the phone's share sheet (manifest `share_target`). Only fills the form: nothing is queued on arrival. */
async function ShareContent({ searchParams }: { searchParams: PageProps<"/share">["searchParams"] }) {
  await verifySession();
  const params = await searchParams;
  const shared = parseShare({ url: one(params.url), text: one(params.text), title: one(params.title) });
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Shared job</h1>
        <Link href="/applications" className="text-sm underline">Applications</Link>
      </header>
      {shared.url ? null : <p role="alert" className="text-sm text-danger-ink">No link was shared. Paste one below.</p>}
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
