import type { ReactNode } from "react";

/** A count with its list folded away. Opening it takes the full row. */
export function SummaryBox({ id, title, hint, count, dot, defaultOpen, children }: {
  /** Anchor. */
  id?: string;
  title: string;
  hint: string;
  count: number;
  /** A status colour class for the dot before the title. */
  dot?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details id={id} open={defaultOpen} className="rounded-xl border border-line bg-card open:col-span-full">
      <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span>
          <h2 className="flex items-center gap-2 text-sm font-medium">
            {dot ? <span aria-hidden className={`h-2 w-2 rounded-full ${dot}`} /> : null}
            {title}
          </h2>
          <span className="mt-0.5 block text-xs text-muted">{hint}</span>
        </span>
        <span className="font-mono text-lg">{count}</span>
      </summary>
      <div className="border-t border-line px-4 py-1">{children}</div>
    </details>
  );
}
