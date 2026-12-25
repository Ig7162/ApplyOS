import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { EmptyState } from "@/components/ui/empty-state";
import { FeatureCard } from "@/components/ui/feature-card";
import { RowMenu } from "@/components/ui/row-menu";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { fieldClass } from "@/components/ui/field";
import { Suspense } from "react";
import Link from "next/link";
import { z } from "zod";
import { db } from "@/db";
import { CONTACTS_PAGE_SIZE, listContacts } from "@/db/contacts";
import { demoContact, loadDemo } from "@/db/demo-mode";
import { DemoNote } from "@/components/demo/demo-note";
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

async function NetworkContent({ searchParams }: { searchParams: PageProps<"/network">["searchParams"] }) {
  const { userId } = await verifySession();
  const view = params.parse(await searchParams);
  const found = await listContacts(db, userId, { ...(view.q ? { query: view.q } : {}), page: view.page });
  const { total } = found;
  const demo = await loadDemo(db, userId);
  const rows = found.rows.map((c) => demoContact(demo, c).contact);
  const pageHref = (page: number) => `/network?${new URLSearchParams({ ...(view.q ? { q: view.q } : {}), page: String(page) }).toString()}` as const;

  return (
    <main className={pageClass}>
      <PageHeader
        title="Network"
        subtitle="Who you know, and referral asks you send yourself."
        actions={demo.on ? undefined : <a href="#add-contacts" className={buttonClass("primary")}>Add contacts</a>}
      />

      {view.company ? <ReferralPanel userId={userId} company={view.company} role={view.role ?? ""} first={view.contact} defaultOpen /> : null}

      <section className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-sans text-sm font-semibold">Contacts <span className="font-mono text-muted">{total}</span></h2>
          {!demo.on && (total > 0 || view.q) ? (
            <RowMenu label="More for contacts">
              <DeleteAllForm />
            </RowMenu>
          ) : null}
        </div>
        {total > 0 || view.q ? (
          <form className="flex flex-wrap gap-2">
            <input name="q" defaultValue={view.q ?? ""} placeholder="Name, company or title" aria-label="Search contacts" className={`${fieldClass} !w-auto min-w-0 flex-1`} />
            <button type="submit" className={buttonClass("secondary")}>Search</button>
          </form>
        ) : null}
        {rows.length === 0 ? (
          view.q ? (
            <EmptyState title="No matches.">Try a shorter name or the company alone.</EmptyState>
          ) : (
            <EmptyState title="No contacts yet.">Add the people you know, and Jobs and Applications will show who works where.</EmptyState>
          )
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line bg-card px-4">
            {rows.map((c) => (
              <li key={c.id} className="py-1">
                <details>
                  <summary className="flex min-h-12 cursor-pointer flex-col justify-center break-words py-1 text-sm">
                    <span className="font-medium">{`${c.firstName} ${c.lastName}`.trim()}</span>
                    <span className="text-[0.8125rem] text-muted">{[c.title, c.company].filter(Boolean).join(" · ")}</span>
                  </summary>
                  {demo.on ? null : <ContactForm
                    contact={{
                      id: c.id, firstName: c.firstName, lastName: c.lastName, company: c.company, title: c.title,
                      profileUrl: c.profileUrl, email: c.email, relationship: c.relationship, uncwAlum: c.uncwAlum, notes: c.notes,
                    }}
                  />}
                  <div className="flex flex-wrap gap-3 py-2 text-sm">
                    {c.company ? (
                      <Link href={`/network?${new URLSearchParams({ company: c.company, contact: c.id }).toString()}`} className={buttonClass("secondary")}>Ask for a referral</Link>
                    ) : null}
                    {demo.on ? null : (
                      <form action={deleteContactAction}>
                        <input type="hidden" name="id" value={c.id} />
                        <ConfirmButton message="Delete this contact? This cannot be undone." className={buttonClass("danger")}>Delete</ConfirmButton>
                      </form>
                    )}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-4 text-sm">
          {view.page > 1 ? <Link href={pageHref(view.page - 1)} className={buttonClass("secondary")}>Previous</Link> : null}
          {view.page * CONTACTS_PAGE_SIZE < total ? <Link href={pageHref(view.page + 1)} className={buttonClass("secondary")}>Next</Link> : null}
        </div>
      </section>

      {demo.on ? <DemoNote>contacts are shown by initials. Turn demo mode off to import or edit them.</DemoNote> : (
        <FeatureCard collapsible id="add-contacts" defaultOpen={total === 0 && !view.q} title="Add contacts" status="Import from LinkedIn or add by hand">
          <p className="max-w-[65ch] text-sm text-muted">
            On LinkedIn: Settings → Data privacy → Get a copy of your data → Connections. Upload the Connections.csv they give you
            (up to 5 MB). ApplyOS never visits LinkedIn and never messages anyone.
          </p>
          <ImportForm />
          <details>
            <summary className="tap cursor-pointer text-sm underline">Add someone by hand</summary>
            <ContactForm />
          </details>
        </FeatureCard>
      )}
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
