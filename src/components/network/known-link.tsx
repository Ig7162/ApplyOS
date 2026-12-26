import Link from "next/link";

/** "You know N people at Company", for lists. */
export function KnownLink({ count, company, role }: { count: number; company: string; role: string }) {
  const query = new URLSearchParams({ company, role });
  return (
    <Link href={`/network?${query.toString()}`} className="tap rounded-full bg-neutral-badge px-2.5 py-0.5 text-xs font-medium text-neutral-badge-ink underline">
      You know {count} {count === 1 ? "person" : "people"} at {company}
    </Link>
  );
}
