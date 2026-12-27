import type { ReactNode } from "react";

/** The first `limit` items, and the rest. A single leftover is not worth hiding. */
export function splitList<T>(items: readonly T[], limit = 5): [shown: T[], rest: T[]] {
  const cut = items.length > limit + 1 ? limit : items.length;
  return [items.slice(0, cut), items.slice(cut)];
}

/** A long list with its tail behind "Show N more". `items` are keyed elements (list items inside `ul`/`ol`). */
export function MoreList({ items, limit, as: List = "ul", className = "flex flex-col gap-3" }: {
  items: readonly ReactNode[];
  limit?: number;
  as?: "ul" | "ol" | "div";
  className?: string;
}) {
  const [shown, rest] = splitList(items, limit);
  return (
    <div className="flex flex-col gap-3">
      <List className={className}>{shown}</List>
      {rest.length > 0 ? (
        <details>
          <summary className="cursor-pointer py-3 text-sm font-medium text-link underline">Show {rest.length} more</summary>
          <List className={`${className} mt-3`}>{rest}</List>
        </details>
      ) : null}
    </div>
  );
}
