import { menuItemClass } from "@/components/ui/menu-item";
import Link from "next/link";
import type { ReactNode } from "react";
import { discardPreparedAction, openPreparedAction, restoreArchivedAction } from "@/app/review/actions";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { MoreList } from "@/components/ui/more-list";
import { RowMenu } from "@/components/ui/row-menu";
import type { PreparedItem } from "@/db/prepared";
import { ARCHIVE_AFTER_DAYS } from "@/domain/archive";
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

export function RestoreForm({ id, className, context }: { id: string; className?: string; context?: ReactNode }) {
  return (
    <form action={restoreArchivedAction} className="flex">
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="secondary" className={className}>Restore{context}</Button>
    </form>
  );
}

/** For a site that blocks automated browsers: the posting, in the user's own. */
export function OpenPostingLink({ href, variant = "primary" }: { href: string; variant?: "primary" | "secondary" }) {
  return <a href={href} target="_blank" rel="noopener noreferrer" className={buttonClass(variant)}>Open the job posting</a>;
}

/**
 * What one prepared application is waiting for, each thing once (domain/prepared-card.ts). Labels and reasons only.
 * `headed` = the card around this already shows the title and the sentence.
 */
export function PreparedDetails({ item, now, headed = false, timeZone }: { item: PreparedItem; now: Date; headed?: boolean; /** The user's own. Absent = the form check is shown elsewhere on the card. */ timeZone?: string | undefined }) {
  const card = preparedCard(item);
  const empty = emptyParkReason({ reason: item.reason, filled: item.filled, needs: item.needs.length, notes: item.notes, savedAccount: item.savedAccount });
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

const rowButton = "w-[4.75rem] shrink-0 !px-0 sm:w-24";

/**
 * One job on one line: who, what, one status, one button and the rest in a menu. On a phone the status drops to a
 * second line. Anything long is cut off; `title` keeps the full text.
 */
export function JobRow({ company, role, status, warn = false, note, action, menu, below }: {
  company: string;
  role: string;
  status: string;
  /** Something is wanted from the user. */
  warn?: boolean;
  /** A second thing that must not be cut off with the status. */
  note?: string | undefined;
  action: ReactNode;
  menu?: ReactNode;
  below?: ReactNode;
}) {
  return (
    <li className="py-1.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="sm:flex sm:items-baseline sm:gap-3">
            <p className="truncate text-sm sm:contents" title={`${company} · ${role}`}>
              <span className="font-medium sm:max-w-[45%] sm:shrink-0 sm:truncate">{company}</span>
              <span className="text-muted sm:hidden"> · </span>
              <span className="text-muted sm:min-w-0 sm:truncate">{role}</span>
            </p>
            <p className={`truncate text-xs sm:max-w-[45%] sm:shrink-0 sm:text-[0.8125rem] ${warn ? "text-warn-ink" : "text-muted"}`} title={status}>{status}</p>
          </div>
          {note ? <p className="text-xs text-muted">{note}</p> : null}
        </div>
        {action}
        {menu ? <RowMenu label={`More actions: ${role} at ${company}`}>{menu}</RowMenu> : null}
      </div>
      {below ? <div className="w-full pb-2 pt-1">{below}</div> : null}
    </li>
  );
}

/** A saved application as one row. Nothing here submits; Discard sits in the menu and asks first. */
export function PreparedRow({ item, status, prompt, archived = false }: { item: PreparedItem; status: string; prompt?: ReactNode; archived?: boolean }) {
  const { ending } = preparedEnding(item);
  const context = <span className="sr-only">: {item.role} at {item.company}</span>;
  const openLabel = ending === "CHECK" ? "Open & check" : "Open & finish";
  const closed = item.postingClosed && !item.sent;
  const answer = !archived && ending !== "CANT" && item.needs.length > 0;
  const review = !archived && ending === "READY";
  const opens = !archived && ending !== "CANT" && !answer && !review;
  const link = (href: string, label: string) => <Link href={href} className={buttonClass("secondary", rowButton)}>{label}{context}</Link>;
  return (
    <JobRow
      company={item.company}
      role={item.role}
      status={status}
      warn={!archived && ending !== "READY" && ending !== "CANT"}
      note={preparedCard(item).checkEmail ? "If you pressed Submit yourself, check your email first." : undefined}
      action={
        archived ? <RestoreForm id={item.id} className={rowButton} context={context} /> : ending === "CANT" ? (
          <a href={item.jobUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary", rowButton)}>Posting{context}</a>
        ) : answer ? link(`/applications/${item.id}/ask`, "Answer") : review ? link(`/applications/${item.id}/ready`, "Review") : (
          <form action={openPreparedAction} className="flex">
            <input type="hidden" name="id" value={item.id} />
            <Button type="submit" className={rowButton}>Open{context}</Button>
          </form>
        )
      }
      menu={
        <>
          {opens || closed ? null : (
            <form action={openPreparedAction}>
              <input type="hidden" name="id" value={item.id} />
              <button type="submit" className={menuItemClass}>{openLabel}</button>
            </form>
          )}
          <Link href={`/applications/${item.id}/live?view=browser`} className={menuItemClass}>Details</Link>
          <a href={item.jobUrl} target="_blank" rel="noopener noreferrer" className={menuItemClass}>View posting</a>
          <DiscardPreparedItem id={item.id} className={`${menuItemClass} text-danger-ink`} />
        </>
      }
      below={prompt}
    />
  );
}

/** What a saved application is waiting for, for its row: the open questions, else the card's sentence. */
const waitingText = (item: PreparedItem): string => (item.needs.length > 0 ? item.needs.join(", ") : preparedCard(item).sentence);

export function PreparedRows({ items, prompts }: {
  items: readonly PreparedItem[];
  /** Shown under a row: the Workday account question. */
  prompts?: ReadonlyMap<string, ReactNode>;
}) {
  return (
    <MoreList
      className="flex flex-col divide-y divide-line"
      items={items.map((item) => <PreparedRow key={item.id} item={item} status={waitingText(item)} prompt={prompts?.get(item.id)} />)}
    />
  );
}

export function PreparedList({ items }: { items: readonly PreparedItem[] }) {
  if (items.length === 0) return null;
  return (
    <SummaryBox title="Saved for you" hint="Closed until you open them" count={items.length} defaultOpen>
      {ENDING_ORDER.map((ending) => ({ ending, rows: items.filter((i) => preparedEnding(i).ending === ending) }))
        .filter((g) => g.rows.length > 0)
        .map((g) => (
          <section key={g.ending}>
            <h3 className="pt-3 text-xs font-medium text-muted">{ENDING_TITLES[g.ending]} ({g.rows.length})</h3>
            <PreparedRows items={g.rows} />
          </section>
        ))}
    </SummaryBox>
  );
}

/** Saved ones that are no longer on the waiting list, folded away: a closed posting, or long left alone. */
export function ShelvedLists({ closed, archived }: { closed: readonly PreparedItem[]; archived: readonly PreparedItem[] }) {
  return (
    <>
      {closed.length > 0 ? (
        <SummaryBox title="Posting closed" hint="Nothing to send them to. View or discard." count={closed.length}>
          <MoreList className="flex flex-col divide-y divide-line" items={closed.map((i) => <PreparedRow key={i.id} item={i} status="The posting has closed." />)} />
        </SummaryBox>
      ) : null}
      {archived.length > 0 ? (
        <SummaryBox title="Archived" hint={`Left alone for ${ARCHIVE_AFTER_DAYS} days. Nothing was deleted.`} count={archived.length}>
          <MoreList className="flex flex-col divide-y divide-line" items={archived.map((i) => <PreparedRow key={i.id} item={i} status={waitingText(i)} archived />)} />
        </SummaryBox>
      ) : null}
    </>
  );
}
