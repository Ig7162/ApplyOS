import type { PreparedItem } from "@/db/prepared";
import { preparedCard } from "@/domain/prepared-card";
import { PreparedRow } from "./prepared-list";

/** The few to do next, already picked and ordered (domain/review-today.ts `nextUp`). */
export function NextUp({ items }: { items: readonly PreparedItem[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="next-title" className="flex flex-col gap-2">
      <h2 id="next-title" className="text-base font-semibold">Next up</h2>
      <ul className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card pl-3 pr-1 sm:pl-4 sm:pr-2">
        {items.map((item) => <PreparedRow key={item.id} item={item} status={preparedCard(item).title} />)}
      </ul>
    </section>
  );
}
