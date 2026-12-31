import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { MoreList } from "@/components/ui/more-list";
import type { QueueItem, ReviewCardDetail, ReviewItem, ReviewQueue } from "@/db/review-queue";
import { detectAts } from "@/domain/job-url";
import { formatWait } from "@/domain/wait-time";
import { reviewCard } from "./review-card";
import { SummaryBox } from "./summary-box";

const ATS_NAME: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday" };

const atsName = (jobUrl: string | undefined): string | null =>
  jobUrl && URL.canParse(jobUrl) ? (ATS_NAME[detectAts(new URL(jobUrl)) ?? ""] ?? null) : null;

/** Column layout shared by the header and the rows. Stacks on a phone. */
const columns = "grid gap-x-4 gap-y-1.5 px-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,0.9fr)_6.5rem] lg:items-center";

function NeedsYouRow({ item, detail, now, prompt }: { item: ReviewItem; detail: ReviewCardDetail | undefined; now: Date; prompt?: ReactNode }) {
  const card = reviewCard(item);
  const ats = atsName(detail?.jobUrl);
  return (
    <li className={`${columns} py-3.5`}>
      <div className="min-w-0">
        <h3 className="text-sm font-medium">{item.company}</h3>
        <p className="text-xs text-muted">{item.role}{ats ? ` · ${ats}` : ""}</p>
        {detail?.draftResume ? <p className="mt-1 text-xs text-link">Tailored resume ready to approve</p> : null}
      </div>
      <div className="min-w-0">
        <p className="text-[0.8125rem] font-medium text-warn-ink">{card.why}</p>
        {card.filled ? <p className="font-mono text-xs text-faint">{card.filled}</p> : null}
      </div>
      <p className="font-mono text-xs text-muted">
        {item.waitingSince ? <><span className="lg:sr-only">Waiting </span>{formatWait(item.waitingSince, now)}</> : null}
      </p>
      <Link href={`/applications/${item.id}/${item.reason === "UNKNOWN_FIELD" ? "ask" : "live"}`} className={buttonClass("secondary", "max-lg:mt-1.5 lg:justify-self-end")}>
        {card.action}
        <span className="sr-only">: {item.role} at {item.company}</span>
      </Link>
      {prompt ? <div className="flex flex-col gap-2 lg:col-span-4">{prompt}</div> : null}
    </li>
  );
}

function RunningRow({ item }: { item: QueueItem }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-2">
      <span className="min-w-0 text-sm"><span className="font-medium">{item.company}</span> <span className="text-muted">{item.role}</span></span>
      <Link href={`/applications/${item.id}/live`} className={buttonClass("ghost")}>
        Watch<span className="sr-only">: {item.role} at {item.company}</span>
      </Link>
    </li>
  );
}

export function ReviewLists({ queue, details, now, prompts, formLines, notReady, saved, children }: {
  queue: ReviewQueue;
  details: ReadonlyMap<string, ReviewCardDetail>;
  now: Date;
  /** Shown inside a row: the Workday account question. */
  prompts?: ReadonlyMap<string, ReactNode>;
  /** Under a queued row: where reading its form stands. */
  formLines?: ReadonlyMap<string, ReactNode>;
  /** Why a queued job is being held as not ready. */
  notReady?: ReadonlyMap<string, string>;
  /** How many closed forms wait for the user, listed under this. */
  saved: number;
  /** The first of the summary boxes under the list (prepared). */
  children?: ReactNode;
}) {
  const { awaiting, running, queued } = queue;
  return (
    <>
      <section aria-labelledby="needs-title">
        <h2 id="needs-title" className="sr-only">Needs you</h2>
        {awaiting.length === 0 ? saved > 0 ? null : (
          <EmptyState title="Nothing is waiting for you.">
            Pick roles on the <Link href="/jobs" className="underline">Jobs</Link> page to queue more.
          </EmptyState>
        ) : (
          <div className="overflow-hidden rounded-xl border border-line bg-card">
            <div aria-hidden className={`${columns} border-b border-line py-2.5 text-[0.6875rem] uppercase tracking-wider text-faint max-lg:hidden`}>
              <span>Application</span>
              <span>Why it stopped</span>
              <span>Waiting</span>
              <span />
            </div>
            <MoreList
              className="flex flex-col divide-y divide-line"
              items={awaiting.map((a) => <NeedsYouRow key={a.id} item={a} detail={details.get(a.id)} now={now} prompt={prompts?.get(a.id)} />)}
            />
          </div>
        )}
      </section>

      <div className="grid items-start gap-4 sm:grid-cols-[repeat(auto-fit,minmax(14rem,1fr))]">
        {children}

        {running.length > 0 ? (
          <SummaryBox title="Filling now" hint="Watch live" count={running.length} dot="bg-success-solid">
            <MoreList className="flex flex-col divide-y divide-line" items={running.map((r) => <RunningRow key={r.id} item={r} />)} />
          </SummaryBox>
        ) : null}

        {queued.length > 0 ? (
          <SummaryBox title="Queued" hint="In the order they will run" count={queued.length}>
            <MoreList
              as="ol"
              className="flex flex-col divide-y divide-line"
              items={queued.map((r, i) => (
                <li key={r.id} className="flex items-center gap-3 py-3 text-sm">
                  <span className="font-mono text-xs text-faint">{i + 1}</span>
                  <span className="flex min-w-0 flex-col gap-1">
                    <span><span className="font-medium">{r.company}</span> <span className="text-muted">{r.role}</span></span>
                    {notReady?.has(r.id) ? <span className="text-xs text-muted">Not ready yet · {notReady.get(r.id)}</span> : formLines?.get(r.id)}
                  </span>
                </li>
              ))}
            />
          </SummaryBox>
        ) : null}
      </div>
    </>
  );
}
