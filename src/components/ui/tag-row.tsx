import type { ReactNode } from "react";

export interface Tag {
  key: string;
  /** Plain words, for the "+N" tooltip and screen readers. */
  label: string;
  node: ReactNode;
}

/** The two most useful tags inline; the rest behind "+N". Pass tags most important first; false entries are skipped. */
export function TagRow({ tags, limit = 2 }: { tags: readonly (Tag | false | null | undefined)[]; limit?: number }) {
  const all = tags.filter((t): t is Tag => Boolean(t));
  const rest = all.slice(limit);
  const names = rest.map((t) => t.label).join(", ");
  return (
    <>
      {all.slice(0, limit).map((t) => <span key={t.key} className="contents">{t.node}</span>)}
      {rest.length > 0 ? (
        <details className="text-xs open:basis-full">
          <summary title={names} aria-label={`${rest.length} more: ${names}`} className="tap inline-block cursor-pointer list-none rounded-full border border-line-strong px-3 py-1 font-medium text-muted [&::-webkit-details-marker]:hidden">
            +{rest.length}
          </summary>
          <span className="mt-2 flex flex-wrap items-center gap-1.5">
            {rest.map((t) => <span key={t.key} className="contents">{t.node}</span>)}
          </span>
        </details>
      ) : null}
    </>
  );
}
