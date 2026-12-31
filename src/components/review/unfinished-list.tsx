import Link from "next/link";
import type { ReactNode } from "react";
import { retryApplicationAction } from "@/app/applications/actions";
import { Button, buttonClass } from "@/components/ui/button";
import { MoreList } from "@/components/ui/more-list";
import type { PreparedItem } from "@/db/prepared";
import type { UnfinishedItem } from "@/db/review-queue";
import { preparedEnding } from "@/domain/ending";
import { unfinishedText } from "@/domain/unfinished";
import { formatWait } from "@/domain/wait-time";
import { OpenPostingLink, PreparedActions } from "./prepared-list";
import { SummaryBox } from "./summary-box";

const rowClass = "flex flex-wrap items-center justify-between gap-3 py-3.5";

function Row({ item, reason, when, children }: { item: { company: string; role: string }; reason: string; when: string; children: ReactNode }) {
  return (
    <li className={rowClass}>
      <div className="flex min-w-0 flex-col">
        <span className="text-sm"><span className="font-medium">{item.company}</span> <span className="text-muted">{item.role}</span></span>
        <span className="text-sm">{reason}</span>
        <span className="text-xs text-muted">{when}</span>
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </li>
  );
}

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
              <Row key={f.id} item={f} reason={reason} when={when(f.id, f.failedAt)}>
                {action === "retry" ? (
                  <form action={retryApplicationAction}>
                    <input type="hidden" name="id" value={f.id} />
                    <Button type="submit">Retry{context}</Button>
                  </form>
                ) : action === "posting" ? <OpenPostingLink href={f.jobUrl} variant="secondary" /> : (
                  <Link href={`/applications/${f.id}/live`} className={buttonClass("secondary")}>Check{context}</Link>
                )}
              </Row>
            );
          }),
          ...stuck.map((p) => (
            <Row key={p.id} item={p} reason={preparedEnding(p).sentence} when={when(p.id, p.preparedAt)}>
              <PreparedActions id={p.id} variant="secondary" postingUrl={p.jobUrl} />
            </Row>
          )),
        ]}
      />
    </SummaryBox>
  );
}
