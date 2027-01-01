import Link from "next/link";
import type { ReactNode } from "react";
import { pageClass } from "@/components/ui/page";
import { PageHeader } from "@/components/ui/page-header";
import { TERMS_VERSION } from "@/domain/terms";

const linkClass = "inline-flex min-h-11 items-center text-link underline";

/** The frame of the pages anyone can read: help, terms and privacy. */
export function DocPage({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <main className={`${pageClass} !max-w-[48rem]`}>
      <PageHeader title={title} subtitle={subtitle} />
      {children}
      <nav aria-label="Help and legal" className="flex flex-wrap gap-x-5 border-t border-line pt-3 text-sm">
        <Link href="/help" className={linkClass}>Help</Link>
        <Link href="/terms" className={linkClass}>Terms of use</Link>
        <Link href="/privacy" className={linkClass}>Privacy</Link>
        <Link href="/review" className={linkClass}>Open ApplyOS</Link>
      </nav>
    </main>
  );
}

export function DraftNotice() {
  return (
    <p role="note" className="rounded-[10px] border border-warn-solid bg-warn px-3.5 py-3 text-sm text-warn-ink">
      <strong className="font-semibold">Draft — not yet reviewed by a lawyer.</strong> Words in [SQUARE BRACKETS] are still to be filled in by the
      person who runs this server. Version {TERMS_VERSION}.
    </p>
  );
}

export function DocSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 text-sm leading-relaxed">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function DocList({ items }: { items: readonly ReactNode[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5">
      {items.map((item, i) => <li key={i}>{item}</li>)}
    </ul>
  );
}

export function DocRows({ rows }: { rows: readonly { name: string; text: string }[] }) {
  return (
    <dl className="divide-y divide-line rounded-xl border border-line bg-card px-3.5">
      {rows.map((r) => (
        <div key={r.name} className="py-2.5">
          <dt className="font-medium">{r.name}</dt>
          <dd className="mt-0.5 text-muted">{r.text}</dd>
        </div>
      ))}
    </dl>
  );
}
