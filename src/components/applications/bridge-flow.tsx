"use client";

import { useActionState, useState } from "react";
import { addApplicationAction, type QueueFormState } from "@/app/applications/actions";
import { findOnCompanySiteAction, watchFromBridgeAction, type BridgeState, type WatchState } from "@/app/applications/bridge-actions";
import type { BridgeHints, BridgeSite } from "@/domain/job-bridge";
import type { Board, KnownPosting } from "@/lib/job-bridge-resolver";

const field =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50";
const button = "rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black";

const ATS_NAME = { GREENHOUSE: "Greenhouse", LEVER: "Lever", ASHBY: "Ashby", WORKDAY: "Workday" } as const;

function Match({ match, company }: { match: KnownPosting; company: string }) {
  const [state, action, pending] = useActionState<QueueFormState, FormData>(addApplicationAction, {});
  const error = state.error ?? Object.values(state.fieldErrors ?? {})[0]?.[0];
  return (
    <form action={action} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
      <input type="hidden" name="jobUrl" value={match.url} />
      <input type="hidden" name="company" value={company} />
      <input type="hidden" name="role" value={match.title.slice(0, 200)} />
      <div className="flex min-w-0 flex-col text-sm">
        <span className="font-medium">{match.title} — {company} ({ATS_NAME[match.ats]})</span>
        {match.location ? <span className="text-xs text-zinc-500">{match.location}</span> : null}
        <a href={match.url} target="_blank" rel="noopener noreferrer" className="truncate text-xs text-zinc-500 underline">{match.url}</a>
      </div>
      {state.message ? (
        <span role="status" className="text-sm">{state.message}</span>
      ) : (
        <button type="submit" disabled={pending} className={button}>{pending ? "Queuing…" : "Queue"}</button>
      )}
      {error ? <span role="alert" className="w-full text-sm text-red-600">{error}</span> : null}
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
        <button type="submit" disabled={pending} className="text-sm underline">Watch {company}</button>
      )}
      {state.error ? <span role="alert" className="text-sm text-red-600">{state.error}</span> : null}
    </form>
  );
}

function Results({ state }: { state: BridgeState }) {
  const { result, company = "" } = state;
  if (!result) return null;
  if (result.kind === "unreachable") return <p role="alert" className="text-sm text-red-600">The job boards didn&apos;t answer. Try again in a minute.</p>;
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
      {result.matches.map((m) => <Match key={m.url} match={m} company={company} />)}
    </div>
  );
}

/** `formId` lets the link field above belong to this form, so Enter there searches. */
export function BridgeFlow({ formId, site, hints }: { formId: string; site: BridgeSite; hints: BridgeHints }) {
  const [state, action, pending] = useActionState<BridgeState, FormData>(findOnCompanySiteAction, {});
  const [company, setCompany] = useState(hints.company);
  const [title, setTitle] = useState(hints.title);
  const [location, setLocation] = useState("");
  const err = state.fieldErrors ?? {};
  return (
    <div className="flex flex-col gap-3">
      <form id={formId} action={action} className="flex flex-col gap-3">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          We&apos;ll find this job on {company.trim() || "the company"}&apos;s own site. ApplyOS never opens {site}.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-sm">
            Company
            <input name="company" required maxLength={200} value={company} onChange={(e) => setCompany(e.target.value)} className={field} />
            {err.company ? <span role="alert" className="text-red-600">{err.company[0]}</span> : null}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Job title
            <input name="title" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} className={field} />
            {err.title ? <span role="alert" className="text-red-600">{err.title[0]}</span> : null}
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Location (optional)
            <input name="location" maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Raleigh, NC" className={field} />
          </label>
        </div>
        <button type="submit" disabled={pending} className={`${button} self-start`}>{pending ? "Looking…" : "Find it"}</button>
      </form>
      {pending ? null : <Results state={state} />}
    </div>
  );
}
