import Link from "next/link";
import { retryApplicationAction } from "@/app/applications/actions";
import { Button, buttonClass } from "@/components/ui/button";
import { MoreList } from "@/components/ui/more-list";
import type { PreparedItem } from "@/db/prepared";
import type { UnfinishedItem } from "@/db/review-queue";
import { preparedEnding } from "@/domain/ending";
import { unfinishedText } from "@/domain/unfinished";
import { formatWait } from "@/domain/wait-time";
import { JobRow, PreparedRow } from "./prepared-list";
import { SummaryBox } from "./summary-box";

/** Jobs that ended with nothing to finish: each with its reason and one thing to do. */
export function UnfinishedList({ failed, stuck, lastNight, now }: {
  failed: readonly UnfinishedItem[];
  /** Saved ones where nothing more can be done here: the posting closed, or the site blocks this browser. */
  stuck: readonly PreparedItem[];
  /** The ids that ran last night. */
  lastNight: ReadonlySet<string>;
  now: Date;
}) {
  if (failed.length + stuck.length === 0) return null;
  const button = "w-[4.75rem] shrink-0 !px-0 sm:w-24";
  const when = (id: string, at: Date) => `${lastNight.has(id) ? "Last night · " : ""}${formatWait(at, now)} ago`;
  return (
    <SummaryBox id="didnt-finish" title="Didn't finish" hint="In the last week, with the reason" count={failed.length + stuck.length} dot="bg-danger-solid" defaultOpen={failed.some((f) => lastNight.has(f.id))}>
      <MoreList
        className="flex flex-col divide-y divide-line"
        items={[
          ...failed.map((f) => {
            const { reason, action } = unfinishedText(f.failureCode);
            const context = <span className="sr-only">: {f.role} at {f.company}</span>;
            return (
              <JobRow
                key={f.id}
                company={f.company}
                role={f.role}
                status={`${reason} · ${when(f.id, f.failedAt)}`}
                action={action === "retry" ? (
                  <form action={retryApplicationAction} className="flex">
                    <input type="hidden" name="id" value={f.id} />
                    <Button type="submit" className={button}>Retry{context}</Button>
                  </form>
                ) : action === "posting" ? (
                  <a href={f.jobUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", button)}>Posting{context}</a>
                ) : (
                  <Link href={`/applications/${f.id}/live`} className={buttonClass("secondary", button)}>Check{context}</Link>
                )}
              />
            );
          }),
          ...stuck.map((p) => <PreparedRow key={p.id} item={p} status={`${preparedEnding(p).sentence} · ${when(p.id, p.preparedAt)}`} />),
        ]}
      />
    </SummaryBox>
  );
}
