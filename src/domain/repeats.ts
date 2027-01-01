/** The same role listed several times, shown as one row. Display grouping only: nothing is merged or deleted. Pure, client safe. */
import { companyKey } from "./company-match";

const plain = (s: string): string =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();

const place = (s: string): string => plain(s).replace(/\b(united states( of america)?|usa)\b/g, " ").replace(/\s+/g, " ").trim();

export const repeatKey = (job: { company: string; title: string; location: string }): string =>
  `${companyKey(job.company)}|${plain(job.title)}|${place(job.location)}`;

export interface RepeatGroup<T> {
  key: string;
  /** In the order given. */
  items: T[];
}

export function groupRepeats<T>(items: readonly T[], keyOf: (item: T) => string): RepeatGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const held = groups.get(key);
    if (held) held.push(item);
    else groups.set(key, [item]);
  }
  return [...groups].map(([key, members]) => ({ key, items: members }));
}

/** What "Select all" ticks: the first of each group, and nothing from a group that already has one queued. */
export function selectPicks(groups: readonly RepeatGroup<{ id: string; queued: boolean }>[]): string[] {
  return groups.flatMap((g) => (g.items.some((i) => i.queued) ? [] : [g.items[0]!.id]));
}
