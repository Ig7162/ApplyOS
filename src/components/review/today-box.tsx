import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import type { TodayRow, TodayRowId } from "@/domain/review-today";

const rowClass = "flex items-center gap-3 px-3 py-2.5 sm:px-4";
const actionClass = "w-[4.75rem] shrink-0 !px-0 sm:w-24";
const summaryClass = "cursor-pointer list-none [&::-webkit-details-marker]:hidden";

const LINKS: Partial<Record<TodayRowId, { href: string; action: string; variant: "primary" | "secondary" }>> = {
  ready: { href: "/review/batch?ready=1", action: "Review", variant: "primary" },
  questions: { href: "/review/questions", action: "Answer", variant: "secondary" },
};

function Words({ row }: { row: TodayRow }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block text-[0.9375rem] font-medium">{row.title}</span>
      <span className="block text-[0.8125rem] text-muted">{row.hint}</span>
    </span>
  );
}

/** One box, one row per move. Two rows go to their own page; two unfold here. */
export function TodayBox({ rows, signIn, rest }: { rows: readonly TodayRow[]; signIn: ReactNode; rest: ReactNode }) {
  if (rows.length === 0) return null;
  return (
    // No overflow clipping: row menus inside open past the box.
    <div className="flex flex-col divide-y divide-line rounded-xl border border-line bg-card">
      {rows.map((row) => {
        const link = LINKS[row.id];
        if (link) {
          return (
            <div key={row.id} className={rowClass}>
              <Words row={row} />
              <Link href={link.href} className={buttonClass(link.variant, actionClass)}>
                {link.action}
                <span className="sr-only">: {row.title}</span>
              </Link>
            </div>
          );
        }
        if (row.id === "signin") {
          return (
            <details key={row.id} id="signin" className="group">
              <summary className={`${summaryClass} ${rowClass}`}>
                <Words row={row} />
                <span aria-hidden className={buttonClass("secondary", actionClass)}>
                  <span className="group-open:hidden">Show</span>
                  <span className="hidden group-open:inline">Hide</span>
                </span>
              </summary>
              <div className="border-t border-line px-3 py-1 sm:px-4">{signIn}</div>
            </details>
          );
        }
        return (
          <details key={row.id} id="rest" className="group">
            <summary className={`${summaryClass} flex min-h-11 items-center gap-1.5 px-3 text-sm text-muted sm:px-4`}>
              {row.title}
              <span aria-hidden className="group-open:rotate-90">▸</span>
            </summary>
            {/* On the page's own surface, so the cards inside are not cards within a card. */}
            <div className="flex flex-col gap-4 rounded-b-xl border-t border-line bg-page p-3 sm:p-4">{rest}</div>
          </details>
        );
      })}
    </div>
  );
}
