"use client";

import { useActionState, useId, useState, type ReactNode } from "react";
import { jobMatchesAction, type JobsFormState } from "@/app/jobs/actions";
import { KnownLink } from "@/components/network/known-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { menuItemClass } from "@/components/ui/menu-item";
import { RowMenu } from "@/components/ui/row-menu";
import { TagRow } from "@/components/ui/tag-row";
import { FlagLines } from "@/components/jobs/posting-flags";
import type { PostingFlags } from "@/domain/posting-caution";
import type { PlaceTag } from "@/domain/job-tags";
import type { FitReason } from "@/domain/job-match";
import { groupRepeats, repeatKey, selectPicks } from "@/domain/repeats";

export interface MatchItem {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  /** When it was posted, in words. */
  posted: string;
  /** What is known about the experience asked for. */
  experience: string;
  saved: boolean;
  /** "Startup · W24", or null. */
  startup: string | null;
  /** On the SimplifyJobs new-grad list. */
  simplify: boolean;
  /** Names of the other GitHub lists naming this role. */
  lists: string[];
  theirStack: boolean;
  /** Ghost-job and scam warnings. */
  flags?: PostingFlags | null;
  /** Saved searches that find it; empty with only one search. */
  foundBy?: string[];
  places: readonly PlaceTag[];
  /** Contacts the user has at this company. */
  known: number;
  /** "You applied here before · 3 days ago", or null. */
  before: string | null;
  score: number;
  reasons: readonly FitReason[];
  /** Not seen before. */
  isNew: boolean;
  autoQueued: boolean;
  firstHour: boolean;
  /** Why the posting is likely to close within days, or null. */
  closingSoon: string | null;
  queued: boolean;
  /** Why ApplyOS would not start it (its site rarely gets finished), or null. */
  notReady: string | null;
  /** "Moves fast" with its basis, or null. */
  movesFast: { label: string; title: string } | null;
  /** Held for the overnight window. */
  tonight: boolean;
}

const tones = { good: "text-ink", bad: "text-danger-ink" } as const;

/** Matched roles as rows with checkboxes, one Queue button and a menu each; queuing a selection asks first. */
export function MatchList({ items, empty, emptyAction, overnight }: {
  items: readonly MatchItem[];
  empty: string;
  emptyAction?: ReactNode;
  overnight: boolean;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const bulkId = useId();
  const [state, action, pending] = useActionState<JobsFormState, FormData>(async (prev, formData) => {
    const next = await jobMatchesAction(prev, formData);
    // React resets a form after its action; keep the selection in step with it. A single card's Queue keeps it.
    if (!formData.has("single")) setSelected(new Set());
    return next;
  }, {});

  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The same role at the same place is one row. A queued one leads it, so pressing Queue shows on the row pressed.
  const groups = groupRepeats(items, repeatKey).map((g) => ({ key: g.key, items: [...g.items].sort((a, b) => Number(b.queued) - Number(a.queued)) }));

  const chosen = items.filter((i) => !i.queued && selected.has(i.id));
  const picks = selectPicks(groups);
  const allChosen = picks.length > 0 && picks.every((id) => selected.has(id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  const row = (m: MatchItem) => (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 ${selected.has(m.id) && !m.queued ? "bg-inset" : ""}`}>
      <label className="-m-3 shrink-0 p-3">
        <input
          form={bulkId}
          type="checkbox"
          name="ids"
          value={m.id}
          checked={selected.has(m.id)}
          disabled={m.queued}
          onChange={(e) => toggle(m.id, e.target.checked)}
          aria-label={`Select ${m.title} at ${m.company}`}
        />
      </label>
      <span title="Fit score out of 100" className={`w-8 shrink-0 text-right font-mono text-base tabular-nums ${m.score >= 70 ? "font-semibold text-ink" : "text-muted"}`}>
        <span className="sr-only">Fit score </span>
        {m.score}
      </span>
      <div className="min-w-0 flex-[1_1_12rem]">
        <h3 className="font-sans text-[0.9375rem] font-semibold">
          <a href={m.url} target="_blank" rel="noopener noreferrer" className="tap break-words hover:underline">{m.title}</a>
        </h3>
        <p className="text-[0.8125rem] text-muted">
          {[m.company, m.location, m.posted].filter(Boolean).join(" · ")}
          {m.before ? <span className="text-warn-ink"> · {m.before}</span> : null}
          {m.reasons.filter((r) => r.tone === "bad").map((r) => <span key={r.text} className="text-danger-ink"> · {r.text}</span>)}
        </p>
        <FlagLines flags={m.flags} />
      </div>
      <div className="flex items-center gap-3 max-md:basis-full max-md:pl-[3.75rem]">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 md:max-w-72 md:justify-end">
        <TagRow
          tags={[
            m.closingSoon !== null && { key: "closing", label: "Closing soon", node: <span title={m.closingSoon}><Badge variant="needs-you">Closing soon</Badge></span> },
            m.notReady !== null && { key: "not-ready", label: "Not ready yet", node: <span title={m.notReady}><Badge variant="prepared">Not ready yet<span className="sr-only">: {m.notReady}</span></Badge></span> },
            m.tonight && { key: "tonight", label: "Tonight", node: <Badge variant="submitted">Tonight</Badge> },
            m.autoQueued && { key: "auto", label: "Auto-queued", node: <Badge variant="needs-you">Auto-queued</Badge> },
            m.firstHour && { key: "first", label: "First-hour", node: <Badge variant="active">First-hour</Badge> },
            m.known > 0 && { key: "known", label: `You know ${m.known} at ${m.company}`, node: <KnownLink count={m.known} company={m.company} role={m.title} /> },
            m.saved && { key: "saved", label: "Saved", node: <Badge variant="prepared">Saved</Badge> },
            m.movesFast !== null && { key: "fast", label: m.movesFast.label, node: <span title={m.movesFast.title}><Badge variant="active">{m.movesFast.label}</Badge></span> },
            m.isNew && { key: "new", label: "New", node: <Badge variant="active">New</Badge> },
            m.startup !== null && { key: "startup", label: m.startup, node: <Badge variant="active">{m.startup}</Badge> },
            ...m.places.map((p) => ({ key: p, label: p, node: <Badge variant={p === "NC" ? "submitted" : "prepared"}>{p}</Badge> })),
            ...(m.foundBy ?? []).map((s) => ({ key: `search-${s}`, label: `Found by ${s}`, node: <span title="The search that found this"><Badge variant="prepared">{s}</Badge></span> })),
            m.simplify && { key: "simplify", label: "SimplifyJobs", node: <Badge variant="prepared">SimplifyJobs</Badge> },
            ...m.lists.map((l) => ({ key: `list-${l}`, label: l, node: <Badge variant="prepared">{l}</Badge> })),
            m.theirStack && { key: "theirstack", label: "TheirStack", node: <Badge variant="prepared">TheirStack</Badge> },
          ]}
        />
      </div>
      <form action={action} className="ml-auto flex items-center gap-1">
        <input type="hidden" name="ids" value={m.id} />
        <input type="hidden" name="single" value="1" />
        {m.queued ? (
          <Badge variant="prepared">Queued</Badge>
        ) : (
          <Button type="submit" name="intent" value="queue" disabled={pending}>
            Queue<span className="sr-only">: {m.title} at {m.company}</span>
          </Button>
        )}
        <RowMenu label={`More for ${m.title} at ${m.company}`}>
          <a href={m.url} target="_blank" rel="noopener noreferrer" className={menuItemClass}>View posting</a>
          {m.queued ? null : (
            <>
              {overnight ? <button type="submit" name="intent" value="tonight" disabled={pending} className={menuItemClass}>Queue for tonight</button> : null}
              {m.saved ? null : <button type="submit" name="intent" value="save" disabled={pending} className={menuItemClass}>Save for later</button>}
              <button type="submit" name="intent" value="dismiss" disabled={pending} className={menuItemClass}>Dismiss</button>
            </>
          )}
          <div className="mt-1 border-t border-line px-3 py-2 text-[0.8125rem]">
            <p className="font-medium">Why this score</p>
            {m.reasons.map((r) => <p key={r.text} className={tones[r.tone]}>{r.text}</p>)}
            <p className="text-muted">{m.experience}</p>
          </div>
        </RowMenu>
      </form>
      </div>
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      {state.message ? <p role="status" className="text-sm text-muted">{state.message}</p> : null}
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
      {items.length === 0 ? (
        <EmptyState title="No matches to show.">
          <p>{empty}</p>
          {emptyAction ? <div className="mt-3">{emptyAction}</div> : null}
        </EmptyState>
      ) : (
        <div className="rounded-xl border border-line bg-card">
          <label className="flex min-h-11 items-center gap-3 border-b border-line px-4 text-[0.8125rem] text-muted">
            <input type="checkbox" checked={allChosen} onChange={(e) => setSelected(new Set(e.target.checked ? picks : []))} />
            Select all ({picks.length}{groups.length < items.length ? ", one of each repeat" : ""})
            <span aria-hidden className="ml-auto">Fit is out of 100</span>
          </label>
          <ul className="divide-y divide-line">
            {groups.map(({ key, items: [lead, ...rest] }) => (
              <li key={key}>
                {row(lead!)}
                {rest.length > 0 ? (
                  <div className="px-4 pb-2 pl-[3.25rem]">
                    <button
                      type="button"
                      aria-expanded={open.has(key)}
                      onClick={() => setOpen(new Set(open.has(key) ? [...open].filter((k) => k !== key) : [...open, key]))}
                      className="tap text-[0.8125rem] font-medium text-link underline"
                    >
                      {rest.length + 1} postings of this role · {open.has(key) ? "Show one" : "Show all"}
                      <span className="sr-only">: {lead!.title} at {lead!.company}</span>
                    </button>
                  </div>
                ) : null}
                {/* Kept in the page while closed, so a ticked posting is still sent. */}
                {rest.length > 0 ? <ul hidden={!open.has(key)} className="divide-y divide-line border-t border-line pl-4">{rest.map((m) => <li key={m.id}>{row(m)}</li>)}</ul> : null}
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* Kept mounted so the checkboxes always belong to a form. */}
      <form
        id={bulkId}
        action={action}
        aria-label="Selected roles"
        hidden={chosen.length === 0}
        className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 self-center md:bottom-5"
      >
        <div className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-line-strong bg-card py-3 pl-5 pr-3.5 shadow-lg">
          <span role="status" className="text-[0.9375rem] font-medium">{chosen.length} {chosen.length === 1 ? "job" : "jobs"} selected</span>
          <button
            type="submit"
            name="intent"
            value="queue"
            disabled={pending}
            onClick={(e) => {
              const count = `${chosen.length} ${chosen.length === 1 ? "application" : "applications"}`;
              if (!window.confirm(`Queue ${count}? Each one is filled in and then waits for you to review and submit.`)) e.preventDefault();
            }}
            className="min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary disabled:opacity-60"
          >
            {pending ? "Working…" : "Queue selected"}
          </button>
          {overnight ? (
            <button type="submit" name="intent" value="tonight" disabled={pending} className="min-h-11 rounded-[10px] border border-line-strong px-3 text-sm font-medium hover:bg-inset">
              Queue for tonight
            </button>
          ) : null}
          <button type="submit" name="intent" value="save" disabled={pending} className="min-h-11 rounded-[10px] px-3 text-sm font-medium hover:bg-inset">Save</button>
          <button type="submit" name="intent" value="dismiss" disabled={pending} className="min-h-11 rounded-[10px] px-3 text-sm font-medium hover:bg-inset">Dismiss</button>
        </div>
      </form>
    </div>
  );
}
