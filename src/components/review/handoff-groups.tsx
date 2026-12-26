"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { getInlineFixStateAction } from "@/app/applications/[id]/live/inline-fix-actions";
import { answerHandoffGroupAction, type GroupMemberResult } from "@/app/review/group-actions";
import { Button, buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { MoreList } from "@/components/ui/more-list";
import { SaveOffer, saveToProfile } from "@/components/live/save-offer";
import type { InlineFix } from "@/domain/inline-fix";

const POLLS = 20;

export interface GroupView {
  key: string;
  label: string;
  input: InlineFix["input"];
  options: string[];
  members: { applicationId: string; company: string }[];
  /** The answer has a place in the profile. */
  save?: { gap: boolean } | undefined;
}

type Outcome = "PENDING" | "FILLED" | "SAVED" | "FAILED";
type Row = GroupMemberResult & { outcome: Outcome };
interface Answered {
  label: string;
  rows: Row[];
}

const WORDS: Record<Outcome, string> = { PENDING: "Filling…", FILLED: "Filled ✓", SAVED: "Saved ✓", FAILED: "Couldn't fill — open it" };

function GroupForm({ group, onAnswered }: { group: GroupView; onAnswered: (results: GroupMemberResult[]) => Promise<void> }) {
  const [values, setValues] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remember, setRemember] = useState(false);
  const companies = [...new Set(group.members.map((m) => m.company))].join(", ");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(null);
    try {
      const sent = await answerHandoffGroupAction(group.key, values, group.members.map((m) => m.applicationId));
      if (!sent.ok) setError(sent.error);
      else {
        const first = sent.results.find((r) => r.status !== "failed");
        const unsaved = remember && first ? await saveToProfile(first.applicationId, first.label, values) : null;
        if (unsaved) setError(unsaved);
        await onAnswered(sent.results);
      }
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setSending(false);
    }
  }

  const shared = { "aria-label": group.label, className: fieldClass, disabled: sending, required: true } as const;
  return (
    <form onSubmit={submit} className={`${cardClass} flex flex-col gap-2`}>
      <p className="font-medium">{group.label}</p>
      <p className="text-sm text-muted">Stops {group.members.length} applications: {companies}</p>
      {group.input === "textarea" ? (
        <textarea {...shared} rows={3} maxLength={2000} value={values[0] ?? ""} onChange={(e) => setValues([e.target.value])} />
      ) : group.input === "select" ? (
        <select {...shared} value={values[0] ?? ""} onChange={(e) => setValues([e.target.value])}>
          <option value="">Choose…</option>
          {group.options.map((o, i) => (
            <option key={`${i}-${o}`} value={o}>{o}</option>
          ))}
        </select>
      ) : group.input === "checklist" ? (
        <fieldset className="flex flex-col" disabled={sending}>
          <legend className="sr-only">{group.label}</legend>
          {group.options.map((o, i) => (
            <label key={`${i}-${o}`} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={values.includes(o)} onChange={(e) => setValues(e.target.checked ? [...values, o] : values.filter((v) => v !== o))} />
              {o}
            </label>
          ))}
        </fieldset>
      ) : (
        <input
          {...shared}
          type={group.input}
          maxLength={2000}
          {...(group.input === "url" ? { pattern: "https://.+", placeholder: "https://", title: "A link starting with https://" } : {})}
          value={values[0] ?? ""}
          onChange={(e) => setValues([e.target.value])}
        />
      )}
      {group.save ? <SaveOffer checked={remember} onChange={setRemember} gap={group.save.gap} disabled={sending} /> : null}
      <Button type="submit" variant="primary" disabled={sending || !values.some((v) => v.trim() !== "")} className="self-start">
        {sending ? "Applying…" : "Apply to all"}
      </Button>
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </form>
  );
}

export interface TopSummary {
  questions: number;
  applications: number;
  /** The first few labels. */
  labels: string[];
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * Stays mounted across page refreshes, so results remain after their question has left the list. With `banner` it is
 * one collapsed line that opens onto the same forms, plus the way to the top questions.
 */
export function HandoffGroups({ groups, banner = false, top = null }: { groups: readonly GroupView[]; banner?: boolean; top?: TopSummary | null }) {
  const router = useRouter();
  const [answered, setAnswered] = useState<Record<string, Answered>>({});
  const open = groups.filter((g) => !answered[g.key]);
  const done = Object.entries(answered);
  if (open.length === 0 && done.length === 0 && !top) return null;

  async function follow(group: GroupView, results: GroupMemberResult[]) {
    const rows: Row[] = results.map((r) => ({ ...r, outcome: r.status === "sent" ? "PENDING" : r.status === "saved" ? "SAVED" : "FAILED" }));
    const show = () => setAnswered((all) => ({ ...all, [group.key]: { label: group.label, rows: rows.map((r) => ({ ...r })) } }));
    show();
    for (let i = 0; i < POLLS && rows.some((r) => r.outcome === "PENDING"); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      for (const r of rows.filter((x) => x.outcome === "PENDING")) {
        const state = await getInlineFixStateAction(r.applicationId, r.label, r.at ?? "").catch(() => "PENDING" as const);
        if (state === "PENDING") continue;
        r.outcome = state === "FILLED" ? "FILLED" : "FAILED";
      }
      show();
    }
    for (const r of rows) if (r.outcome === "PENDING") r.outcome = "FAILED";
    show();
    router.refresh();
  }

  const count = open.length > 0 ? Math.max(...open.map((g) => g.members.length)) : 0;
  const unblocked = new Set(open.flatMap((g) => g.members.map((m) => m.applicationId))).size;
  const forms = (
    <>
      {open.length > 0 ? (
        <MoreList
          as="div"
          items={open.map((g) => (
            <GroupForm key={g.key} group={g} onAnswered={(results) => follow(g, results)} />
          ))}
        />
      ) : null}
      {done.map(([key, a]) => (
        <div key={key} className={`${cardClass} flex flex-col gap-1`} aria-live="polite">
          <p className="font-medium">{a.label}</p>
          <ul className="text-sm">
            {a.rows.map((r) => (
              <li key={r.applicationId} className="flex flex-wrap items-center gap-2">
                <span>{r.company}:</span>
                {r.outcome === "FAILED" ? (
                  <Link href={`/applications/${r.applicationId}/live`} className="tap text-link underline">{WORDS.FAILED}</Link>
                ) : (
                  <span>{WORDS[r.outcome]}</span>
                )}
                {r.error ? <span className="text-muted">{r.error}</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );

  if (!banner) {
    return (
      <section aria-labelledby="handoff-groups-title" className="flex flex-col gap-3">
        <h2 id="handoff-groups-title" className="text-base font-semibold">{count > 0 ? `Answer once for ${count} applications` : "Answered"}</h2>
        {forms}
      </section>
    );
  }

  const summary =
    open.length > 0
      ? `${plural(open.length, "question")} would unblock ${plural(unblocked, "application")}`
      : done.length > 0
        ? "Answers sent"
        : top
          ? `${plural(top.questions, "question")} stopped ${plural(top.applications, "application")} in the last 30 days`
          : "";
  return (
    <details className="group rounded-xl border border-warn-solid/40 bg-card">
      <summary className="flex min-h-13 cursor-pointer list-none items-center gap-3 px-4 py-2.5 text-sm [&::-webkit-details-marker]:hidden">
        <span className="flex-1">
          <strong className="font-semibold text-warn-ink">Answer once:</strong> {summary}
        </span>
        <span className="shrink-0 text-[0.8125rem] text-link group-open:hidden">Answer now</span>
        <span className="hidden shrink-0 text-[0.8125rem] text-muted group-open:inline">Close</span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-line p-4">
        {forms}
        {top ? (
          <div className="flex flex-col gap-1 text-sm">
            <p className="font-medium">Top questions stopping your runs</p>
            <ul className="text-muted">
              {top.labels.map((label) => <li key={label}>{label}</li>)}
            </ul>
            <Link href="/review/questions" className={buttonClass("secondary", "mt-2 self-start")}>Answer them once</Link>
          </div>
        ) : null}
      </div>
    </details>
  );
}
