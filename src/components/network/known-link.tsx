import Link from "next/link";

/** "You know N people at Company", for lists. */
export function KnownLink({ count, company, role }: { count: number; company: string; role: string }) {
  const query = new URLSearchParams({ company, role });
  return (
    <Link href={`/network?${query.toString()}`} className="tap rounded-full bg-warn px-3 py-1 text-xs font-medium text-warn-ink underline">
      You know {count} {count === 1 ? "person" : "people"} at {company}
    </Link>
  );
}
