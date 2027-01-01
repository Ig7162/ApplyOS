import type { StoredProof } from "@/db/form-proofs";
import type { PreparedItem } from "@/db/prepared";
import Link from "next/link";
import type { ReactNode } from "react";
import { cancelApplicationAction, queueForTonightAction, retryApplicationAction } from "@/app/applications/actions";
import { discardPreparedAction } from "@/app/review/actions";
import { FlagLines } from "@/components/jobs/posting-flags";
import type { PostingFlags } from "@/domain/posting-caution";
import { KnownLink } from "@/components/network/known-link";
import { OpenPreparedForm, RestoreForm } from "@/components/review/prepared-list";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { menuItemClass } from "@/components/ui/menu-item";
import { RowMenu } from "@/components/ui/row-menu";
import { TagRow } from "@/components/ui/tag-row";
import type { ApplicationRow as Row } from "@/db/applications";
import { BULK_FORM_ID } from "@/domain/bulk";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { notTheForm } from "@/domain/ending";
import { formatReportCounts, type ReportCounts } from "@/domain/fill-report";
import { detectAts } from "@/domain/job-url";
import { pipelineStage } from "@/domain/pipeline";
import type { Shelf } from "@/domain/turn";
import type { WorkdayAccountStatus } from "@/domain/workday-account";
import { statusLine, stopAction, type StatusTone } from "@/domain/stop-reason";
import { ApplyYourself, RunAnyway } from "./not-ready";
import { OutcomeMenu } from "./outcome-menu";

const TONE: Readonly<Record<StatusTone, string>> = {
  "needs-you": "text-warn-ink font-medium",
  active: "text-success-ink",
  submitted: "text-indigo-badge-ink",
  failed: "text-danger-ink",
  prepared: "text-muted",
};

const ATS_NAME: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday" };

export interface ApplicationRowProps {
  row: Row;
  report?: ReportCounts;
  /** Where a saved application is listed; only "waiting" ones are counted (domain/turn.ts). */
  shelf?: Shelf;
  submission?: { auto: boolean; submittedAt: Date | null };
  /** An automatically tailored resume to preview. */
  resumeId?: string;
  known?: number;
  closing?: { label: string | null; reason: string };
  fast?: { label: string; title: string } | null;
  upcoming: boolean;
  overnight: boolean;
  /** Recorded outcome, already masked for demo mode. */
  outcome: string | null;
  /** Recorded dates that can go in a calendar. */
  calendar?: readonly ("interview" | "offer")[];
  /** The parked row of a prepared application. */
  parked?: Pick<PreparedItem, "reason" | "needs" | "notes" | "proof" | "postingClosed" | "savedAccount"> | undefined;
  /** A waiting sign-in wall at an employer with a saved account. */
  savedAccount?: WorkdayAccountStatus | undefined;
  /** A waiting final review: the form check of its current attempt. */
  proof?: StoredProof | undefined;
  /** Something the posting asks for that the user said they do not have. */
  warning?: string | undefined;
  /** Ghost-job and scam warnings; left out once submitted. */
  flags?: PostingFlags | undefined;
  /** A queued application's "Form read" line. */
  formLine?: ReactNode;
  /** Why a queued job is being held as not ready. */
  notReady?: string | undefined;
  /** Demo mode: no "Run anyway". */
  demo?: boolean;
}

function IdForm({ id, action, children, className, confirm }: { id: string; action: (f: FormData) => Promise<void>; children: ReactNode; className: string; confirm?: string }) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      {confirm ? <ConfirmButton message={confirm} className={className}>{children}</ConfirmButton> : <button type="submit" className={className}>{children}</button>}
    </form>
  );
}

/** Rows that can be discarded or retried together: saved forms, and failed ones nothing was pressed on. */
export const selectable = (at: ReturnType<typeof pipelineStage>, pressed: boolean): boolean => !pressed && (at === "prepared" || at === "failed");

/** One application: who, where it stands, at most two tags, one action, and the rest behind a menu. */
export function ApplicationRow({ row: r, shelf = "waiting", report, submission, resumeId, known, closing, fast, upcoming, overnight, outcome, parked, warning, formLine, proof, notReady, demo, savedAccount, calendar, flags }: ApplicationRowProps) {
  const at = pipelineStage(r);
  const live = `/applications/${r.id}/live` as const;
  const status = statusLine({
    status: r.status,
    reason: r.humanActionReason,
    failureCode: r.failureCode,
    needsYou: report?.needsYou,
    parked: parked ? { reason: parked.reason, filled: report ? report.filled + report.ai : undefined, needs: parked.needs.length, notes: parked.notes, savedAccount: parked.savedAccount } : undefined,
    savedAccount,
    tonight: r.overnightHold,
    notReady: notReady !== undefined,
    autoReturn: r.autoReturn,
    proven: proof?.proven ?? parked?.proof?.proven,
    notApplication: notTheForm(proof ?? parked?.proof),
    ...(parked?.postingClosed ? { postingClosed: true } : {}),
    submittedOn: submission?.submittedAt?.toLocaleDateString("en-US", { month: "short", day: "numeric" }),
  });
  const ats = URL.canParse(r.jobUrl) ? ATS_NAME[detectAts(new URL(r.jobUrl)) ?? ""] : undefined;
  const danger = `${menuItemClass} text-danger-ink`;
  const visible = buttonClass("secondary");
  const context = <span className="sr-only">: {r.role} at {r.company}</span>;

  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1.2fr)_13rem]">
      <div className="col-span-2 flex min-w-0 items-start gap-2 lg:col-span-1">
        {selectable(at, Boolean(submission)) ? (
          <label className="-m-2 shrink-0 p-2">
            <input form={BULK_FORM_ID} type="checkbox" name="ids" value={r.id} aria-label={`Select ${r.role} at ${r.company}`} />
          </label>
        ) : null}
        <div className="min-w-0 flex-1">
        <Link href={live} className="group/name block pointer-coarse:min-h-11">
          <h3 className="text-sm font-medium group-hover/name:underline">{r.company}</h3>
          <p className="text-xs text-muted">{r.role}</p>
        </Link>
        {resumeId ? <p className="text-xs text-faint">Tailored automatically</p> : null}
        {warning ? <p className="text-xs text-warn-ink">{warning}</p> : null}
        <FlagLines flags={flags} />
        </div>
      </div>
      {/* A held job's reason is a sentence: it takes the whole row, under the rest on a wide screen. */}
      <p className={`col-span-full text-[0.8125rem] ${notReady ? "lg:order-last" : "flex items-center gap-2 lg:col-span-1"} ${TONE[status.tone]}`}>
        {status.tone === "active" ? <span aria-hidden className="h-2 w-2 shrink-0 rounded-full bg-success-solid" /> : null}
        {status.text}
        {notReady ? <span className="text-muted"> · {notReady}</span> : null}
      </p>
      {/* Holds the status column's place. */}
      {notReady ? <div aria-hidden className="hidden lg:block" /> : null}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-mono">
        <TagRow
          tags={[
            closing?.label === "Closing soon" && { key: "closing", label: "Closing soon", node: <span title={closing.reason}><Badge variant="needs-you">Closing soon</Badge></span> },
            ...r.tags.map((tag) => ({ key: `tag-${tag}`, label: tag, node: <Badge variant="prepared">{tag}</Badge> })),
            r.status === "QUEUED" && r.overnightHold && { key: "tonight", label: "Tonight", node: <Badge variant="prepared">Tonight</Badge> },
            known !== undefined && { key: "known", label: `You know ${known} at ${r.company}`, node: <KnownLink count={known} company={r.company} role={r.role} /> },
            r.firstHour && { key: "first", label: "First-hour", node: <Badge variant="prepared">First-hour</Badge> },
            fast && { key: "fast", label: fast.label, node: <span title={fast.title}><Badge variant="prepared">{fast.label}</Badge></span> },
            ats !== undefined && { key: "ats", label: ats, node: <span className="text-xs text-muted">{ats}</span> },
          ]}
        />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1 has-[[data-outcome]_details[open]]:col-span-full">
        {r.status === "AWAITING_HUMAN" ? (
          <Link href={live} className={visible}>{stopAction(r.humanActionReason)}{context}</Link>
        ) : null}
        {r.status === "RUNNING" ? <Link href={live} className={visible}>Watch{context}</Link> : null}
        {notReady ? <ApplyYourself href={r.jobUrl} context={`${r.role} at ${r.company}`} /> : null}
        {at === "queued" && !notReady ? <Link href={live} className={buttonClass("ghost")}>Details{context}</Link> : null}
        {at === "prepared" && shelf === "closed" ? <a href={r.jobUrl} target="_blank" rel="noopener noreferrer" className={visible}>View posting{context}</a> : null}
        {at === "prepared" && shelf === "archived" ? <RestoreForm id={r.id} context={context} /> : null}
        {at === "prepared" && (shelf === "waiting" || shelf === "cant") ? <OpenPreparedForm id={r.id} variant="secondary" /> : null}
        {at === "failed" && !submission ? <IdForm id={r.id} action={retryApplicationAction} className={visible}>Retry</IdForm> : null}
        {r.status === "SUBMITTED" ? (
          <div data-outcome className="min-w-0 has-[details[open]]:w-full">
            <OutcomeMenu applicationId={r.id} summary={outcome} calendar={calendar} />
          </div>
        ) : null}
        <RowMenu label={`More actions: ${r.role} at ${r.company}`}>
          <Link href={live} className={menuItemClass}>Open application</Link>
          <a href={r.jobUrl} title={r.jobUrl} target="_blank" rel="noopener noreferrer" className={menuItemClass}>View posting</a>
          {report ? <Link href={live} className={menuItemClass}>{formatReportCounts(report, r.status === "SUBMITTED")}</Link> : null}
          {upcoming ? <Link href={`${live}#upcoming`} className={menuItemClass}>Answer upcoming questions</Link> : null}
          {resumeId ? <a className={menuItemClass} href={`/api/tailored-resumes/${resumeId}/preview`} target="_blank" rel="noopener noreferrer">Preview tailored resume</a> : null}
          {submission?.submittedAt ? <Link href={live} className={menuItemClass}>{submission.auto ? "Submitted automatically" : "Submitted"} · screenshots</Link> : null}
          {overnight && ((at === "queued" && !r.overnightHold) || (at === "failed" && !submission)) ? (
            <IdForm id={r.id} action={queueForTonightAction} className={menuItemClass}>Queue for tonight</IdForm>
          ) : null}
          {notReady && !demo ? <RunAnyway id={r.id} className={menuItemClass} /> : null}
          {r.status === "QUEUED" ? <IdForm id={r.id} action={cancelApplicationAction} className={danger}>Cancel</IdForm> : null}
          {at === "prepared" ? <IdForm id={r.id} action={discardPreparedAction} className={danger} confirm="Discard this application? The filled form is thrown away. You can undo for a few minutes.">Discard</IdForm> : null}
        </RowMenu>
      </div>
      {formLine ? <div className="col-span-full">{formLine}</div> : null}
      {submission && r.status === "FAILED" ? (
        <form action={retryApplicationAction} className="col-span-full flex flex-wrap items-center gap-3 text-xs">
          <input type="hidden" name="id" value={r.id} />
          <span role="alert" className="text-danger-ink">{SUBMIT_UNKNOWN_MESSAGE}</span>
          <Link href={live} className="tap underline">View screenshots</Link>
          <label className="flex min-h-11 items-center gap-1">
            <input type="checkbox" name="checkedNotSubmitted" value="yes" required />
            I checked: it did not go through
          </label>
          <button type="submit" className={buttonClass("secondary")}>Retry</button>
        </form>
      ) : null}
    </li>
  );
}
