/** The small things around Today's list: what changed, the end of the day and the first-week steps. */
import Link from "next/link";
import { dismissChecklistAction } from "@/app/review/today-actions";
import { buttonClass } from "@/components/ui/button";
import { doneTodayText, type DoneToday, type FirstWeek, type SinceItem } from "@/domain/today";

export function SinceLine({ items }: { items: readonly SinceItem[] }) {
  if (items.length === 0) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-3 text-[0.8125rem] text-muted">
      <span>Since you were gone:</span>
      {items.map((i) => (
        <Link key={i.href} href={i.href} className="inline-flex min-h-11 items-center text-link underline">{i.text}</Link>
      ))}
    </p>
  );
}

export function DoneForToday({ done, running }: { done: DoneToday; running: number }) {
  const text = doneTodayText(done);
  return (
    <section aria-labelledby="done-title" className="flex flex-col items-center gap-1 rounded-xl border border-line bg-card px-4 py-8 text-center">
      <h2 id="done-title" className="text-lg font-semibold">You&apos;re done for today</h2>
      <p className="text-sm text-muted">{text ? `Today: ${text}` : "Nothing is waiting for you."}</p>
      {running > 0 ? <p className="text-sm text-muted">{running} still being filled.</p> : null}
    </section>
  );
}

export function FirstWeekList({ list }: { list: FirstWeek }) {
  return (
    <details open className="rounded-xl border border-line bg-card">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm font-medium sm:px-4">
        Getting started <span className="font-mono text-xs text-muted">{list.done} of {list.items.length}</span>
      </summary>
      <ul className="border-t border-line px-3 sm:px-4">
        {list.items.map((i) => (
          <li key={i.id} className="flex items-center gap-2 text-sm">
            <span aria-hidden className={i.done ? "text-success-ink" : "text-faint"}>{i.done ? "✓" : "○"}</span>
            {i.done ? (
              <span className="inline-flex min-h-11 items-center text-muted line-through">{i.title}<span className="sr-only"> (done)</span></span>
            ) : (
              <Link href={i.href} className="inline-flex min-h-11 items-center text-link underline">{i.title}</Link>
            )}
          </li>
        ))}
      </ul>
      <form action={dismissChecklistAction} className="border-t border-line px-1 sm:px-2">
        <button type="submit" className={buttonClass("ghost")}>Hide this list</button>
      </form>
    </details>
  );
}
