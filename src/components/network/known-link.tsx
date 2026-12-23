import Link from "next/link";

/** "You know N people at Company", for lists. */
export function KnownLink({ count, company, role }: { count: number; company: string; role: string }) {
  const query = new URLSearchParams({ company, role });
  return (
    <Link href={`/network?${query.toString()}`} className="tap text-xs font-medium text-blue-700 underline dark:text-blue-400">
      You know {count} {count === 1 ? "person" : "people"} at {company}
    </Link>
  );
}
