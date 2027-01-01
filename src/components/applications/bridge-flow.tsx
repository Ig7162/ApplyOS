"use client";

import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import Link from "next/link";
import { useActionState, useState } from "react";
import { addApplicationAction, type QueueFormState } from "@/app/applications/actions";
import { findOnCompanySiteAction, watchFromBridgeAction, type BridgeState, type WatchState } from "@/app/applications/bridge-actions";
import type { BridgeHints, BridgeSite } from "@/domain/job-bridge";
import type { Board, KnownPosting } from "@/lib/job-bridge-resolver";

const field =
  fieldClass;
const button = buttonClass("primary");

const ATS_NAME = { GREENHOUSE: "Greenhouse", LEVER: "Lever", ASHBY: "Ashby", WORKDAY: "Workday", SIMPLIFY: "SimplifyJobs", THEIRSTACK: "TheirStack", GITHUB: "GitHub job list" } as const;

function Match({ match, company, doItNow }: { match: KnownPosting; company: string; doItNow: boolean }) {
  const [state, action, pending] = useActionState<QueueFormState, FormData>(addApplicationAction, {});
  const error = state.error ?? Object.values(state.fieldErrors ?? {})[0]?.[0];
  return (
    <form action={action} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line p-3">
      <input type="hidden" name="jobUrl" value={match.url} />
      {doItNow ? <input type="hidden" name="doItNow" value="yes" /> : null}
      <input type="hidden" name="company" value={company} />
      <input type="hidden" name="role" value={match.title.slice(0, 200)} />
      <div className="flex min-w-0 flex-col text-sm">
        <span className="font-medium">{match.title} — {company} ({ATS_NAME[match.ats]})</span>
        {match.location ? <span className="text-xs text-muted">{match.location}</span> : null}
        <a href={match.url} target="_blank" rel="noopener noreferrer" className="truncate text-xs text-muted underline">{match.url}</a>
      </div>
      {state.message ? (
        <span role="status" className="text-sm">{state.message}</span>
      ) : (
        <button type="submit" disabled={pending} className={button}>{pending ? "Queuing…" : "Queue"}</button>
      )}
      {error ? <span role="alert" className="w-full text-sm text-danger-ink">{error}</span> : null}
    </form>
  );
}

function Watch({ board, company }: { board: Board; company: string }) {
  const [state, action, pending] = useActionState<WatchState, FormData>(watchFromBridgeAction, {});
  return (
    <form action={action} className="flex items-center gap-3">
      <input type="hidden" name="ats" value={board.ats} />
      <input type="hidden" name="token" value={board.token} />
      {state.message ? (
        <span role="status" className="text-sm">{state.message}</span>
      ) : (
        <button type="submit" disabled={pending} className={buttonClass("ghost")}>Watch {company}</button>
      )}
      {state.error ? <span role="alert" className="text-sm text-danger-ink">{state.error}</span> : null}
    </form>
  );
}

function Results({ state, doItNow }: { state: BridgeState; doItNow: boolean }) {
  const { result, company = "" } = state;
  if (!result) return null;
  if (result.kind === "unreachable") return <p role="alert" className="text-sm text-danger-ink">The job boards didn&apos;t answer. Try again in a minute.</p>;
  if (result.kind === "none") {
    return (
      <div className="flex flex-col gap-2">
        <p role="status" className="text-sm">Couldn&apos;t find it on {company}&apos;s site — paste the company&apos;s careers link instead.</p>
        {result.watch ? <Watch key={result.watch.token} board={result.watch} company={company} /> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p role="status" className="text-sm font-medium">{result.matches.length === 1 ? "Found:" : "Which one is it?"}</p>
      {result.matches.map((m) => <Match key={m.url} match={m} company={company} doItNow={doItNow} />)}
    </div>
  );
}

/** `formId` lets the link field above belong to this form, so Enter there searches. */
export function BridgeFlow({ formId, site, hints, doItNow }: { formId: string; site: BridgeSite; hints: BridgeHints; doItNow: boolean }) {
  const [state, action, pending] = useActionState<BridgeState, FormData>(findOnCompanySiteAction, {});
  const [company, setCompany] = useState(hints.company);
  const [title, setTitle] = useState(hints.title);
  const [location, setLocation] = useState("");
  const err = state.fieldErrors ?? {};
  return (
    <div className="flex flex-col gap-3">
      <form id={formId} action={action} className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          We&apos;ll find this job on {company.trim() || "the company"}&apos;s own site. ApplyOS never opens {site}.
        </p>
        <Link href="/my-details" className="inline-flex min-h-11 items-center self-start text-sm text-link underline">Applying there yourself? Copy my details</Link>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-sm">
            Company
            <input name="company" required maxLength={200} value={company} onChange={(e) => setCompany(e.target.value)} className={field} />
            {err.company ? <span role="alert" className="text-danger-ink">{err.company[0]}</span> : null}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Job title
            <input name="title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className={field} />
            {err.title ? <span role="alert" className="text-danger-ink">{err.title[0]}</span> : null}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Location (optional)
            <input name="location" maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Raleigh, NC" className={field} />
          </label>
        </div>
        <button type="submit" disabled={pending} className={`${button} self-start`}>{pending ? "Looking…" : "Find it"}</button>
      </form>
      {pending ? null : <Results state={state} doItNow={doItNow} />}
    </div>
  );
}
