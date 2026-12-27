"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { findPeopleAction, readPeopleAction, writeNoteAction } from "@/app/applications/hiring-manager-actions";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import type { Person } from "@/domain/hiring-manager";
import type { HiringView } from "@/lib/hiring-manager-service";

const FAILURES: Readonly<Record<string, string>> = {
  TOO_MANY_THIS_HOUR: "Too many searches this hour. Try again later.",
  NO_SOURCES: "No job posting or company page could be read.",
  AI_CAP: "The daily AI limit is used up. Try again tomorrow.",
};

function NoteForm({ person, busy, onSubmit }: { person: Person; busy: boolean; onSubmit: (input: unknown) => void }) {
  const [channel, setChannel] = useState<"LINKEDIN" | "EMAIL">("LINKEDIN");
  const linkedin = channel === "LINKEDIN";
  return (
    <form
      className="flex flex-col gap-2 rounded-md bg-soft p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const to = String(new FormData(e.currentTarget).get("to") ?? "");
        onSubmit(linkedin ? { channel, name: person.name, linkedinUrl: to } : { channel, name: person.name, email: to });
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        Kind of note
        <select className={fieldClass} value={channel} onChange={(e) => setChannel(e.target.value === "EMAIL" ? "EMAIL" : "LINKEDIN")}>
          <option value="LINKEDIN">LinkedIn note (you send it)</option>
          <option value="EMAIL">Email (sent only after you approve it)</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {linkedin ? "Their profile link (paste it)" : "Their email address (only one you know is theirs)"}
        <input key={channel} name="to" required type={linkedin ? "url" : "email"} placeholder={linkedin ? "https://www.linkedin.com/in/…" : ""} className={fieldClass} />
      </label>
      <Button type="submit" variant="primary" disabled={busy}>Create draft</Button>
    </form>
  );
}

export function HiringManager({ applicationId, role, initial, readOnly }: { applicationId: string; role: string; initial: HiringView; readOnly?: boolean }) {
  const [view, setView] = useState(initial);
  const [writingTo, setWritingTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const queued = view.state === "QUEUED";
  const waiting = queued || view.note === "QUEUED";

  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(async () => {
      const next = await readPeopleAction(applicationId).catch(() => null);
      if (!next) return;
      // The pending marker expires if no worker picked the job up.
      setView(queued && next.state === "NONE" ? { ...next, state: "FAILED" } : next);
    }, 2500);
    return () => clearInterval(timer);
  }, [waiting, queued, applicationId]);

  const find = () =>
    start(async () => {
      const next = await findPeopleAction(applicationId);
      if (next) setView(next);
    });
  const write = (input: unknown) =>
    start(async () => {
      setError(null);
      const result = await writeNoteAction(applicationId, input);
      if ("error" in result) return setError(result.error);
      setWritingTo(null);
      if (result.view) setView(result.view);
    });
  const network = `/network?${new URLSearchParams({ company: view.company, role }).toString()}`;

  const found = view.people.length;
  const status = queued ? "Reading public pages…" : view.state === "FAILED" ? "The search did not finish" : view.state === "DONE" ? (found === 0 ? "Nobody named" : `${found} ${found === 1 ? "person" : "people"} found`) : "Not searched yet";

  return (
    <FeatureCard
      collapsible
      title="Who to contact"
      status={status}
      action={
        <Button variant={view.state === "DONE" ? "secondary" : "primary"} onClick={find} disabled={pending || queued}>
          {queued ? "Reading public pages…" : view.state === "DONE" ? "Search again" : "Find people"}
        </Button>
      }
    >
      {view.known.map((name) => (
        <Link key={name} href={network} className="tap text-sm font-medium underline">
          You know {name} at {view.company} — ask for a referral
        </Link>
      ))}
      {view.state === "FAILED" ? (
        <p role="alert" className="text-sm text-danger-ink">{FAILURES[view.code ?? ""] ?? "The search did not finish. Try again."}</p>
      ) : null}
      {view.state === "DONE" && view.people.length === 0 ? (
        <p className="text-sm text-muted">Nobody is named in the posting or on the company&apos;s own pages.</p>
      ) : null}
      {view.people.length ? (
        <ul className="flex flex-col divide-y divide-line">
          {view.people.map((p) => (
            <li key={p.name} className="flex flex-col gap-2 py-3 text-sm">
              <span className="break-words"><span className="font-medium">{p.name}</span> · {p.title}</span>
              <span className="border-l-2 border-line-strong pl-3 text-muted">“{p.why}”</span>
              <span className="text-xs text-muted">
                From{" "}
                {p.source.includes(".") ? (
                  <a href={`https://${p.source}`} target="_blank" rel="noopener noreferrer" className="underline">{p.source}</a>
                ) : (
                  `the ${p.source}`
                )}{" "}
                · {p.confidence} confidence
              </span>
              {readOnly ? null : writingTo === p.name ? (
                <NoteForm person={p} busy={pending} onSubmit={write} />
              ) : (
                <Button onClick={() => setWritingTo(p.name)} disabled={view.note === "QUEUED"}>Write a note</Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      <p role="status" className="text-sm">
        {view.note === "QUEUED" ? "Writing the draft…" : null}
        {view.note === "DONE" ? <>Draft ready. <Link href="/outreach" className="underline">Review it in Outreach</Link>.</> : null}
        {view.note === "FAILED" ? "The draft could not be written. Try again." : null}
      </p>
      <a href={view.searchUrl} target="_blank" rel="noopener noreferrer" className="tap text-sm underline">Search LinkedIn yourself</a>
      <p className="text-xs text-muted">From the posting and the company&apos;s public pages; may be out of date. ApplyOS never guesses email addresses.</p>
    </FeatureCard>
  );
}
