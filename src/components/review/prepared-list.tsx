import Link from "next/link";
import type { ReactNode } from "react";
import { discardPreparedAction, openPreparedAction } from "@/app/review/actions";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { MoreList } from "@/components/ui/more-list";
import type { PreparedItem } from "@/db/prepared";
import { isSiteBlockedNotes, noticeGateNote } from "@/domain/block-page";
import { ENDING_ORDER, ENDING_TITLES, notTheForm, preparedEnding } from "@/domain/ending";
import { emptyParkReason } from "@/domain/stop-reason";
import { formatWait } from "@/domain/wait-time";
import { proofLine } from "@/domain/proof";
import { formatCheckedAt } from "@/lib/proof-view";
import { preparedCard, unsaid } from "@/domain/prepared-card";
import { SummaryBox } from "./summary-box";

const muted = "text-sm text-muted";

/** The "Open & finish" button on its own, for the phone action bar on the live page. */
export function OpenPreparedForm({ id, variant = "primary", label = "Open & finish" }: { id: string; variant?: "primary" | "secondary"; label?: string | undefined }) {
  return (
    <form action={openPreparedAction} className="flex">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant={variant} className="w-full">{label}</Button>
    </form>
  );
}

const DISCARD_CONFIRM = "Discard this application? The filled form is thrown away and this cannot be undone.";

/** "Discard" as an overflow menu entry. */
export function DiscardPreparedItem({ id, className }: { id: string; className: string }) {
  return (
    <form action={discardPreparedAction}>
      <input type="hidden" name="id" value={id} />
      <ConfirmButton message={DISCARD_CONFIRM} className={className}>Discard</ConfirmButton>
    </form>
  );
}

/** For a site that blocks automated browsers: the posting, in the user's own. */
export function OpenPostingLink({ href, variant = "primary" }: { href: string; variant?: "primary" | "secondary" }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClass(variant)}>Open the job posting</a>;
}

export function PreparedActions({ id, variant = "primary", postingUrl, label = "Open & finish" }: { id: string; variant?: "primary" | "secondary"; postingUrl?: string | undefined; label?: string | undefined }) {
  return (
    <div className="flex items-center gap-3">
      {postingUrl ? <OpenPostingLink href={postingUrl} variant={variant} /> : null}
      <form action={openPreparedAction}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" variant={postingUrl ? "secondary" : variant}>{label}</Button>
      </form>
      <form action={discardPreparedAction}>
        <input type="hidden" name="id" value={id} />
        <ConfirmButton message={DISCARD_CONFIRM} className={buttonClass("danger")}>Discard</ConfirmButton>
      </form>
    </div>
  );
}

/**
 * What one prepared application is waiting for, each thing once (domain/prepared-card.ts). Labels and reasons only.
 * `headed` = the card around this already shows the title and the sentence.
 */
export function PreparedDetails({ item, now, headed = false, timeZone }: { item: PreparedItem; now: Date; headed?: boolean; /** The user's own. Absent = the form check is shown elsewhere on the card. */ timeZone?: string | undefined }) {
  const card = preparedCard(item);
  const empty = emptyParkReason({ reason: item.reason, filled: item.filled, needs: item.needs.length, notes: item.notes });
  const extras = headed || noticeGateNote(item.notes) || isSiteBlockedNotes(item.notes) ? card.extras : [...unsaid(empty ? [empty] : [], [card.sentence]), ...card.extras];
  return (
    <div className="flex min-w-0 flex-col">
      {headed ? null : <span className="text-sm font-medium">{card.sentence}</span>}
      {extras.map((line) => (
        <span key={line} className={muted}>{line}</span>
      ))}
      {item.reason === "FINAL_REVIEW" && item.proof && timeZone && !headed && !notTheForm(item.proof) ? <span className="text-xs text-muted">{proofLine(item.proof.result)} · {formatCheckedAt(item.proof.result.at, timeZone)}</span> : null}
      <span className="text-xs text-muted">
        Saved {formatWait(item.preparedAt, now)} ago{item.tailored ? " · tailored resume" : ""}
        {item.saved || item.filled === 0 ? "" : " · will be filled again from your profile"}
      </span>
      {item.postingClosed ? <span className="text-xs font-medium text-danger-ink">Posting closed</span> : null}
      {card.checkEmail ? <span className="text-xs text-muted">If you pressed Submit yourself, check your email first.</span> : null}
    </div>
  );
}

export function PreparedList({ items, now, prompts, defaultOpen, timeZone }: {
  timeZone: string;
  items: readonly PreparedItem[];
  now: Date;
  /** Shown inside a row: the Workday account question. */
  prompts?: ReadonlyMap<string, ReactNode>;
  defaultOpen?: boolean;
}) {
  if (items.length === 0) return null;
  return (
    <SummaryBox title="Saved for you" hint="Closed until you open them" count={items.length} defaultOpen={defaultOpen}>
      {ENDING_ORDER.map((ending) => ({ ending, rows: items.filter((i) => preparedEnding(i).ending === ending) }))
        .filter((g) => g.rows.length > 0)
        .map((g) => (
      <section key={g.ending}>
      <h3 className="pt-3 text-xs font-medium text-muted">{ENDING_TITLES[g.ending]} ({g.rows.length})</h3>
      <MoreList
        className="flex flex-col divide-y divide-line"
        items={g.rows.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
            <div className="flex min-w-0 flex-col">
              <span className="text-sm"><span className="font-medium">{item.company}</span> <span className="text-muted">{item.role}</span></span>
              <PreparedDetails item={item} now={now} timeZone={timeZone} />
            </div>
            {item.needs.length > 0 ? <Link href={`/applications/${item.id}/ask`} className={buttonClass("secondary")}>Answer</Link> : null}
            <PreparedActions id={item.id} variant="secondary" label={preparedEnding(item).ending === "CHECK" ? "Open & check" : undefined} postingUrl={isSiteBlockedNotes(item.notes) ? item.jobUrl : undefined} />
            {prompts?.get(item.id) ? <div className="w-full">{prompts.get(item.id)}</div> : null}
          </li>
        ))}
      />
      </section>
        ))}
    </SummaryBox>
  );
}
