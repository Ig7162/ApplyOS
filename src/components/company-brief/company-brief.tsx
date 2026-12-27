"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import { generateBriefAction, readBriefAction } from "@/app/applications/company-brief-actions";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import type { BriefView } from "@/lib/company-brief-service";

const FAILURES: Readonly<Record<string, string>> = {
  TOO_MANY_THIS_HOUR: "Too many briefs this hour. Try again later.",
  NOT_CONFIGURED: "No AI provider is configured.",
  NO_SOURCES: "No job posting or company page could be read.",
  NOT_SUPPORTED_BY_SOURCES: "Nothing reliable could be written from the pages found.",
  AI_CAP: "The daily AI limit is used up. Try again tomorrow.",
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function CompanyBrief({ applicationId, initial }: { applicationId: string; initial: BriefView }) {
  const [view, setView] = useState(initial);
  const [pending, start] = useTransition();
  const queued = view.state === "QUEUED";

  useEffect(() => {
    if (!queued) return;
    const timer = setInterval(async () => {
      const next = await readBriefAction(applicationId).catch(() => null);
      if (!next) return;
      // The pending marker expires if no worker picked the job up.
      setView(next.state === "NONE" ? { ...next, state: "FAILED" } : next);
    }, 2500);
    return () => clearInterval(timer);
  }, [queued, applicationId]);

  const generate = () =>
    start(async () => {
      const next = await generateBriefAction(applicationId);
      if (next) setView(next);
    });
  const { company, role } = view;
  const sources = [...new Set([...(company?.sources ?? []), ...(role?.sources ?? [])])];

  const status = queued ? "Reading public pages…" : view.state === "FAILED" ? "Could not be generated" : role || company ? "Ready · from public pages" : "Not generated yet";

  return (
    <FeatureCard
      collapsible
      title="Company brief"
      status={status}
      action={
        <Button variant={role || company ? "secondary" : "primary"} onClick={generate} disabled={pending || queued}>
          {queued ? "Reading public pages…" : role ? "Regenerate" : company ? "Add role notes" : "Generate brief"}
        </Button>
      }
    >
      <p role="status" className="sr-only">{queued ? "Generating the company brief" : view.state === "DONE" ? "Company brief ready" : ""}</p>
      {view.state === "FAILED" ? (
        <p role="alert" className="text-sm text-danger-ink">{FAILURES[view.code ?? ""] ?? "The brief could not be generated. Try again."}</p>
      ) : null}
      {company?.whatTheyBuild ? <Section title="What they build"><p className="text-sm">{company.whatTheyBuild}</p></Section> : null}
      {company?.products.length ? <Section title="Products"><p className="text-sm">{company.products.join(" · ")}</p></Section> : null}
      {role?.teamContext ? <Section title="Team and role"><p className="text-sm">{role.teamContext}</p></Section> : null}
      {role?.stack.length ? (
        <Section title="Tech stack signals">
          <p className="text-sm">{role.stack.map((s) => (s.inProfile ? `${s.name} (in your profile)` : s.name)).join(" · ")}</p>
        </Section>
      ) : null}
      {role?.talkingPoints.length ? (
        <Section title="Worth mentioning">
          <ul className="flex flex-col gap-3 text-sm">
            {role.talkingPoints.map((p) => (
              <li key={p.bullet} className="flex flex-col gap-1">
                <span>{p.angle}</span>
                <span className="border-l-2 border-line-strong pl-3 text-muted">{p.bullet} ({p.from})</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {company?.headlines.length ? (
        <Section title="From their blog or news page">
          <ul className="list-disc pl-5 text-sm">{company.headlines.map((h) => <li key={h}>{h}</li>)}</ul>
        </Section>
      ) : null}
      {sources.length ? <p className="text-sm text-muted">Sources used: {sources.join(", ")}</p> : null}
      <p className="text-sm text-muted">From public pages; may be incomplete or out of date. Check before you repeat it.</p>
    </FeatureCard>
  );
}
