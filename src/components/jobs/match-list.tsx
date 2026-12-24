"use client";

import { useActionState, useId, useState } from "react";
import { jobMatchesAction, type JobsFormState } from "@/app/jobs/actions";
import { KnownLink } from "@/components/network/known-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FitRing } from "@/components/ui/fit-ring";
import { TagRow } from "@/components/ui/tag-row";
import type { PlaceTag } from "@/domain/job-tags";
import type { FitReason } from "@/domain/job-match";

export interface MatchItem {
  id: string;
  title: string;
  company: string;
  location: string;
  url: string;
  meta: string;
  /** "Startup · W24", or null. */
  startup: string | null;
  /** On the SimplifyJobs new-grad list. */
  simplify: boolean;
  places: readonly PlaceTag[];
  /** Contacts the user has at this company. */
  known: number;
  score: number;
  reasons: readonly FitReason[];
  /** Not seen before. */
  isNew: boolean;
  autoQueued: boolean;
  firstHour: boolean;
  /** Why the posting is likely to close within days, or null. */
  closingSoon: string | null;
  queued: boolean;
  /** "Moves fast" with its basis, or null. */
  movesFast: { label: string; title: string } | null;
  /** Held for the overnight window. */
  tonight: boolean;
}

const tones = { good: "text-link", bad: "text-danger-ink" } as const;

/** Matched roles with checkboxes and a Queue button each; queuing a selection asks first. */
export function MatchList({ items, empty, overnight }: { items: readonly MatchItem[]; empty: string; overnight: boolean }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const bulkId = useId();
  const [state, action, pending] = useActionState<JobsFormState, FormData>(async (prev, formData) => {
    const next = await jobMatchesAction(prev, formData);
    // React resets a form after its action; keep the selection in step with it. A single card's Queue keeps it.
    if (!formData.has("single")) setSelected(new Set());
    return next;
  }, {});

  const chosen = items.filter((i) => !i.queued && selected.has(i.id));
  const selectable = items.filter((i) => !i.queued);
  const allChosen = selectable.length > 0 && chosen.length === selectable.length;
  const toggle = (id: string, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(id);
    else next.delete(id);
    setSelected(next);
  };

  return (
    <div className="flex flex-col gap-3">
      {state.message ? <p role="status" className="text-sm text-muted">{state.message}</p> : null}
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
      {items.length === 0 ? (
        <EmptyState title="No matches to show.">{empty}</EmptyState>
      ) : (
        <>
          <label className="flex min-h-11 items-center gap-2 self-start px-5 text-sm">
            <input type="checkbox" className="h-[1.375rem] w-[1.375rem]" checked={allChosen} onChange={(e) => setSelected(new Set(e.target.checked ? selectable.map((i) => i.id) : []))} />
            Select all ({selectable.length})
          </label>
          <ul className="flex flex-col gap-3">
            {items.map((m) => (
              <li key={m.id} className={`flex flex-wrap items-center gap-4 rounded-2xl border bg-card px-5 py-4 ${selected.has(m.id) && !m.queued ? "border-accent" : "border-line"}`}>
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
                    className="h-[1.375rem] w-[1.375rem]"
                  />
                </label>
                <FitRing score={m.score} />
                <div className="min-w-0 flex-[1_1_16rem]">
                  <h3 className="font-sans text-base font-semibold">
                    <a href={m.url} target="_blank" rel="noopener noreferrer" className="tap break-words hover:underline">{m.title}</a>
                  </h3>
                  <p className="mt-0.5 text-sm text-muted">{[m.company, m.location].filter(Boolean).join(" · ")}</p>
                  <p className="text-[0.8125rem] text-muted">{m.meta}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <TagRow
                      tags={[
                        m.closingSoon !== null && { key: "closing", label: "Closing soon", node: <span title={m.closingSoon}><Badge variant="needs-you">Closing soon</Badge></span> },
                        m.tonight && { key: "tonight", label: "Tonight", node: <Badge variant="submitted">Tonight</Badge> },
                        m.autoQueued && { key: "auto", label: "Auto-queued", node: <Badge variant="needs-you">Auto-queued</Badge> },
                        m.firstHour && { key: "first", label: "First-hour", node: <Badge variant="active">First-hour</Badge> },
                        m.known > 0 && { key: "known", label: `You know ${m.known} at ${m.company}`, node: <KnownLink count={m.known} company={m.company} role={m.title} /> },
                        m.movesFast !== null && { key: "fast", label: m.movesFast.label, node: <span title={m.movesFast.title}><Badge variant="active">{m.movesFast.label}</Badge></span> },
                        m.isNew && { key: "new", label: "New", node: <Badge variant="active">New</Badge> },
                        m.startup !== null && { key: "startup", label: m.startup, node: <Badge variant="active">{m.startup}</Badge> },
                        ...m.places.map((p) => ({ key: p, label: p, node: <Badge variant={p === "NC" ? "submitted" : "prepared"}>{p}</Badge> })),
                        m.simplify && { key: "simplify", label: "SimplifyJobs", node: <Badge variant="prepared">SimplifyJobs</Badge> },
                      ]}
                    />
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2 max-sm:w-full max-sm:items-stretch">
                  <span className="flex max-w-64 flex-wrap justify-end gap-x-2 text-[0.8125rem] max-sm:justify-start">
                    {m.reasons.map((r) => <span key={r.text} className={tones[r.tone]}>{r.text}</span>)}
                  </span>
                  {m.queued ? (
                    <Badge variant="prepared">Queued</Badge>
                  ) : (
                    <form action={action} className="flex flex-col">
                      <input type="hidden" name="ids" value={m.id} />
                      <input type="hidden" name="single" value="1" />
                      <Button type="submit" name="intent" value="queue" variant="primary" disabled={pending}>
                        Queue<span className="sr-only">: {m.title} at {m.company}</span>
                      </Button>
                    </form>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {/* Kept mounted so the checkboxes always belong to a form. */}
      <form
        id={bulkId}
        action={action}
        aria-label="Selected roles"
        hidden={chosen.length === 0}
        className="on-dark sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 self-center md:bottom-5"
      >
        <div className="flex flex-wrap items-center justify-center gap-3 rounded-[14px] bg-sidebar py-3 pl-5 pr-3.5 text-white shadow-lg">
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
            className="min-h-11 rounded-[10px] bg-[#2dd4bf] px-4 text-sm font-semibold text-[#042f2e] disabled:opacity-60"
          >
            {pending ? "Working…" : "Queue selected"}
          </button>
          {overnight ? (
            <button type="submit" name="intent" value="tonight" disabled={pending} className="min-h-11 rounded-[10px] border border-white/40 px-3 text-sm font-medium hover:bg-white/10">
              Queue for tonight
            </button>
          ) : null}
          <button type="submit" name="intent" value="save" disabled={pending} className="min-h-11 rounded-[10px] px-3 text-sm font-medium hover:bg-white/10">Save</button>
          <button type="submit" name="intent" value="dismiss" disabled={pending} className="min-h-11 rounded-[10px] px-3 text-sm font-medium hover:bg-white/10">Dismiss</button>
        </div>
      </form>
    </div>
  );
}
