"use client";

import { createContext, use, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { fieldClass } from "@/components/ui/field";
import { useTabs } from "@/components/ui/tabs";
import { ANSWER_GROUPS, type AnswerGroupId } from "./answer-fields";

const Groups = createContext<{ group: AnswerGroupId; selectGroup: (id: AnswerGroupId) => void }>({ group: "eligibility", selectGroup: () => undefined });
export const useAnswerGroups = () => use(Groups);

export interface GroupSummary {
  /** Common questions with no answer. */
  unset: number;
  /** Shown instead of a tick for a group that is not counted (saved answers: how many). */
  total?: number;
  counted: boolean;
}

function Mark({ summary }: { summary: GroupSummary }) {
  if (summary.unset > 0) return <span className="font-mono text-xs text-warn-ink">{summary.unset}<span className="sr-only"> not set</span></span>;
  if (summary.counted) return <span className="text-success-ink">✓<span className="sr-only"> all set</span></span>;
  return summary.total === undefined ? null : <span className="font-mono text-xs text-faint">{summary.total}</span>;
}

/**
 * The group list beside the answers (a select on phones). Every group stays mounted and the others are hidden, because
 * one form spans them and replaces the whole profile on save.
 */
export function AnswerLayout({ summaries, initial, children }: { summaries: Record<AnswerGroupId, GroupSummary>; initial: AnswerGroupId; children: ReactNode }) {
  const { active } = useTabs();
  const [group, selectGroup] = useState<AnswerGroupId>(initial);
  const on = active === "answers";

  useEffect(() => {
    const fromHash = () => {
      if (window.location.hash === "#application-preferences") selectGroup("preferences");
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  // The browser cannot point at an invalid field in a hidden group: show the group, then report it again.
  function onInvalid(e: FormEvent) {
    const field = e.target as HTMLInputElement;
    const box = field.closest<HTMLElement>("[data-group]");
    if (!box?.hidden) return;
    selectGroup(box.dataset.group as AnswerGroupId);
    setTimeout(() => field.reportValidity(), 60);
  }

  return (
    <Groups value={{ group, selectGroup }}>
      <div onInvalidCapture={onInvalid} className={on ? "flex flex-col gap-4 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:items-start md:gap-8" : "flex flex-col"}>
        {on ? (
          <>
            <label className="flex flex-col gap-1 text-sm md:hidden">
              Group
              <select value={group} onChange={(e) => selectGroup(e.target.value as AnswerGroupId)} className={fieldClass}>
                {ANSWER_GROUPS.map((g) => (
                  <option key={g.id} value={g.id}>{g.label}{summaries[g.id].unset > 0 ? ` (${summaries[g.id].unset} not set)` : ""}</option>
                ))}
              </select>
            </label>
            <nav aria-label="Answer groups" className="sticky top-4 hidden flex-col gap-0.5 md:flex">
              {ANSWER_GROUPS.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  aria-current={g.id === group}
                  onClick={() => selectGroup(g.id)}
                  className="flex min-h-11 items-center justify-between gap-2 rounded-md px-2.5 text-left text-[0.8125rem] text-muted hover:bg-inset hover:text-ink aria-[current=true]:bg-inset aria-[current=true]:font-medium aria-[current=true]:text-ink"
                >
                  {g.label}
                  <Mark summary={summaries[g.id]} />
                </button>
              ))}
            </nav>
          </>
        ) : null}
        {/* The anchor other pages link to; `flex-col` with no gap of its own so hidden groups leave no space. */}
        <div id="common-answers" className="flex min-w-0 max-w-3xl flex-col">{children}</div>
      </div>
    </Groups>
  );
}

export function AnswerGroup({ id, note, children }: { id: AnswerGroupId; note?: ReactNode; children: ReactNode }) {
  const { group } = useAnswerGroups();
  const label = ANSWER_GROUPS.find((g) => g.id === id)?.label;
  return (
    <section id={id === "preferences" ? "application-preferences" : undefined} data-group={id} hidden={group !== id} aria-label={label} className="mb-4">
      <h2 className="text-base font-semibold">{label}</h2>
      {note ? <p className="mt-1 text-[0.8125rem] text-muted">{note}</p> : null}
      <div className="mt-3 flex flex-col divide-y divide-line rounded-xl border border-line bg-card">{children}</div>
    </section>
  );
}
