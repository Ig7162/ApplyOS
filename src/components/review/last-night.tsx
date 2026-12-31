import Link from "next/link";
import { cardClass } from "@/components/ui/card";
import type { UnfinishedItem } from "@/db/review-queue";
import { restartedText, unfinishedText } from "@/domain/unfinished";

const linkClass = "tap font-medium text-link underline";

/** The morning after an overnight run: what came of it, and by name what broke or had to start again. */
export function LastNight({ summary, broke, restarted }: {
  summary: string;
  broke: readonly UnfinishedItem[];
  restarted: readonly { id: string; company: string; status: string; failureCode: string | null; times: number }[];
}) {
  return (
    <section aria-labelledby="last-night" className={`${cardClass} flex flex-col gap-2`}>
      <h2 id="last-night" className="text-sm font-semibold">Last night</h2>
      <p className="text-sm">{summary}</p>
      {broke.length + restarted.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-muted">
          {broke.map((b) => (
            <li key={b.id}><Link href={`/applications/${b.id}/live`} className={linkClass}>{b.company}</Link>: {unfinishedText(b.failureCode).reason.replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase())}</li>
          ))}
          {restarted.map((r) => (
            <li key={r.id}><Link href={`/applications/${r.id}/live`} className={linkClass}>{r.company}</Link>: {restartedText(r)}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
