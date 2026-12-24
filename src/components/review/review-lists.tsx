import Link from "next/link";
import { Badge, badgeVariantFor } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { MoreList } from "@/components/ui/more-list";
import type { QueueItem, ReviewCardDetail, ReviewItem, ReviewQueue } from "@/db/review-queue";
import { detectAts } from "@/domain/job-url";
import { formatWait } from "@/domain/wait-time";
import type { ReactNode } from "react";
import { reviewCard } from "./review-card";

const h2 = "text-lg font-semibold";
const ATS_NAME: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday" };

const atsName = (jobUrl: string | undefined): string | null =>
  jobUrl && URL.canParse(jobUrl) ? (ATS_NAME[detectAts(new URL(jobUrl)) ?? ""] ?? null) : null;

const Initial = ({ name }: { name: string }) => (
  <span aria-hidden className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-soft font-heading font-semibold text-link">
    {name.trim().charAt(0).toUpperCase()}
  </span>
);

function NeedsYouCard({ item, detail, now, prompt }: { item: ReviewItem; detail: ReviewCardDetail | undefined; now: Date; prompt?: ReactNode }) {
  const card = reviewCard(item);
  const ats = atsName(detail?.jobUrl);
  const line = [item.company, ats, card.filled].filter(Boolean).join(" · ");
  return (
    <li className={`${cardClass} flex flex-wrap items-center gap-4`}>
      <Initial name={item.company} />
      <div className="min-w-0 flex-[1_1_15rem]">
        <h3 className="font-sans text-base font-semibold">{item.role}</h3>
        <p className="mt-0.5 text-sm text-muted">{line}</p>
        <p className="mt-2 text-[0.8125rem] text-muted">
          {card.note}
          {item.waitingSince ? ` · waiting ${formatWait(item.waitingSince, now)}` : ""}
        </p>
        {detail?.draftResume ? <p className="mt-1 text-[0.8125rem] text-link">Tailored resume ready to approve</p> : null}
      </div>
      <Badge variant={badgeVariantFor(item.reason ?? "AWAITING_HUMAN")}>{card.badge}</Badge>
      <Link href={`/applications/${item.id}/live`} className={buttonClass("primary", "max-sm:w-full")}>
        {card.action}
        <span className="sr-only">: {item.role} at {item.company}</span>
      </Link>
      {prompt}
    </li>
  );
}

function RunningRow({ item }: { item: QueueItem }) {
  return (
    <li className={`${cardClass} flex flex-wrap items-center justify-between gap-3 py-3`}>
      <span className="text-[0.9375rem] font-medium">{item.company} · {item.role}</span>
      <span className="flex items-center gap-3">
        <Badge variant={badgeVariantFor("RUNNING")}>Running</Badge>
        <Link href={`/applications/${item.id}/live`} className={buttonClass("ghost")}>
          Watch<span className="sr-only">: {item.role} at {item.company}</span>
        </Link>
      </span>
    </li>
  );
}

export function ReviewLists({ queue, details, now, prompts, children }: {
  queue: ReviewQueue;
  details: ReadonlyMap<string, ReviewCardDetail>;
  now: Date;
  /** Shown inside a card: the Workday account question. */
  prompts?: ReadonlyMap<string, ReactNode>;
  /** Shown between what needs the user and what is only running or queued. */
  children?: ReactNode;
}) {
  const { awaiting, running, queued } = queue;
  return (
    <>
      <section aria-labelledby="needs-title" className="flex flex-col gap-3">
        <h2 id="needs-title" className={h2}>Needs you</h2>
        {awaiting.length === 0 ? (
          <EmptyState title="Nothing is waiting for you.">
            Pick roles on the <Link href="/jobs" className="underline">Jobs</Link> page to queue more.
          </EmptyState>
        ) : (
          <MoreList items={awaiting.map((a) => <NeedsYouCard key={a.id} item={a} detail={details.get(a.id)} now={now} prompt={prompts?.get(a.id)} />)} />
        )}
      </section>

      {children}

      {running.length > 0 ? (
        <section aria-labelledby="running-title" className="flex flex-col gap-3">
          <h2 id="running-title" className={h2}>Running</h2>
          <MoreList items={running.map((r) => <RunningRow key={r.id} item={r} />)} />
        </section>
      ) : null}

      {queued.length > 0 ? (
        <section aria-labelledby="queued-title" className="flex flex-col gap-3">
          <h2 id="queued-title" className={h2}>Queued ({queued.length})</h2>
          <MoreList
            as="ol"
            className={`${cardClass} flex flex-col divide-y divide-line py-1`}
            items={queued.map((r, i) => (
              <li key={r.id} className="flex items-center gap-3 py-3 text-sm">
                <span className="text-muted">#{i + 1}</span>
                <span className="font-medium">{r.role} at {r.company}</span>
              </li>
            ))}
          />
        </section>
      ) : null}
    </>
  );
}
