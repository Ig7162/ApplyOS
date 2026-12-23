import { Suspense } from "react";
import Link from "next/link";
import { z } from "zod";
import { db } from "@/db";
import { CONTACTS_PAGE_SIZE, listContacts } from "@/db/contacts";
import { ContactForm, DeleteAllForm, ImportForm } from "@/components/network/contact-forms";
import { ReferralPanel } from "@/components/network/referral-panel";
import { PageSkeleton } from "@/components/page-skeleton";
import { verifySession } from "@/lib/session";
import { deleteContactAction } from "./actions";

const params = z.object({
  company: z.string().max(200).optional().catch(undefined),
  role: z.string().max(200).optional().catch(undefined),
  contact: z.string().uuid().optional().catch(undefined),
  q: z.string().max(200).optional().catch(undefined),
  page: z.coerce.number().int().positive().catch(1),
});

const box = "flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";

async function NetworkContent({ searchParams }: { searchParams: PageProps<"/network">["searchParams"] }) {
  const { userId } = await verifySession();
  const view = params.parse(await searchParams);
  const { rows, total } = await listContacts(db, userId, { ...(view.q ? { query: view.q } : {}), page: view.page });
  const pageHref = (page: number) => `/network?${new URLSearchParams({ ...(view.q ? { q: view.q } : {}), page: String(page) }).toString()}` as const;

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Network</h1>
        <nav className="flex flex-wrap gap-x-4 text-sm">
          <Link href="/jobs" className="tap underline">Jobs</Link>
          <Link href="/applications" className="tap underline">Applications</Link>
          <Link href="/dashboard" className="tap underline">Dashboard</Link>
        </nav>
      </header>

      {view.company ? <ReferralPanel userId={userId} company={view.company} role={view.role ?? ""} first={view.contact} /> : null}

      <section className={box}>
        <h2 className="text-lg font-medium">Import your connections</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          On LinkedIn: Settings → Data privacy → Get a copy of your data → Connections. Upload the Connections.csv they give you
          (up to 5 MB). ApplyOS never visits LinkedIn and never messages anyone.
        </p>
        <ImportForm />
        <details>
          <summary className="tap cursor-pointer text-sm underline">Add someone by hand</summary>
          <ContactForm />
        </details>
      </section>

      <section className={box}>
        <h2 className="text-lg font-medium">Contacts ({total})</h2>
        <form className="flex flex-wrap gap-2">
          <input name="q" defaultValue={view.q ?? ""} placeholder="Name, company or title" aria-label="Search contacts" className="tap min-w-0 flex-1 rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700" />
          <button type="submit" className="tap text-sm underline">Search</button>
        </form>
        {rows.length === 0 ? (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{view.q ? "No matches." : "No contacts yet."}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-zinc-200 dark:divide-zinc-800">
            {rows.map((c) => (
              <li key={c.id} className="py-2">
                <details>
                  <summary className="tap cursor-pointer break-words text-sm">
                    <span className="font-medium">{`${c.firstName} ${c.lastName}`.trim()}</span>
                    <span className="text-zinc-500">{[c.title, c.company].filter(Boolean).map((v) => ` · ${v}`).join("")}</span>
                  </summary>
                  <ContactForm
                    contact={{
                      id: c.id, firstName: c.firstName, lastName: c.lastName, company: c.company, title: c.title,
                      profileUrl: c.profileUrl, email: c.email, relationship: c.relationship, uncwAlum: c.uncwAlum, notes: c.notes,
                    }}
                  />
                  <div className="flex flex-wrap gap-3 pt-2 text-sm">
                    {c.company ? (
                      <Link href={`/network?${new URLSearchParams({ company: c.company, contact: c.id }).toString()}`} className="tap underline">Ask for a referral</Link>
                    ) : null}
                    <form action={deleteContactAction}>
                      <input type="hidden" name="id" value={c.id} />
                      <button type="submit" className="tap text-red-600 underline">Delete</button>
                    </form>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-4 text-sm">
          {view.page > 1 ? <Link href={pageHref(view.page - 1)} className="tap underline">Previous</Link> : null}
          {view.page * CONTACTS_PAGE_SIZE < total ? <Link href={pageHref(view.page + 1)} className="tap underline">Next</Link> : null}
        </div>
        {total > 0 || view.q ? <DeleteAllForm /> : null}
      </section>
    </main>
  );
}

export default function NetworkPage({ searchParams }: PageProps<"/network">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <NetworkContent searchParams={searchParams} />
    </Suspense>
  );
}
