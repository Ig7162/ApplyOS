import type { ReactNode } from "react";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { cardClass } from "@/components/ui/card";
import { FeatureCard } from "@/components/ui/feature-card";
import { GLYPH_LABELS, type AtsReport, type Check, type CheckStatus, type DateRange, type SeenLine } from "@/domain/ats-mirror";

const card = `${cardClass} flex min-w-0 flex-col gap-3`;
const h2 = "text-lg font-semibold";

const STATUS: Readonly<Record<CheckStatus, { label: string; variant: BadgeVariant }>> = {
  fail: { label: "Fix", variant: "failed" },
  warn: { label: "Check", variant: "needs-you" },
  info: { label: "Note", variant: "prepared" },
  pass: { label: "OK", variant: "active" },
};
const ORDER: CheckStatus[] = ["fail", "warn", "info", "pass"];

function CheckItem({ check }: { check: Check }) {
  return (
    <li className="flex items-start gap-3">
      <span className="w-16 shrink-0">
        <Badge variant={STATUS[check.status].variant}>{STATUS[check.status].label}</Badge>
      </span>
      <div className="min-w-0 text-sm">
        <p className="font-medium">{check.title}</p>
        <p className="break-words text-muted">{check.detail}</p>
        {check.fix ? <p className="mt-0.5">How to fix: {check.fix}</p> : null}
      </div>
    </li>
  );
}

export function Checklist({ checks }: { checks: Check[] }) {
  const count = (s: CheckStatus) => checks.filter((c) => c.status === s).length;
  return (
    <section className={card} aria-labelledby="ats-health">
      <h2 id="ats-health" className={h2}>Parse health</h2>
      <p className="text-sm text-muted">
        {count("fail")} to fix, {count("warn")} to check, {count("pass")} fine. This is a checklist, not a score.
      </p>
      <ul className="flex flex-col gap-4">
        {ORDER.filter((s) => s !== "pass").flatMap((s) => checks.filter((c) => c.status === s)).map((c) => (
          <CheckItem key={c.id} check={c} />
        ))}
      </ul>
      {count("pass") > 0 ? (
        <details>
          <summary className="cursor-pointer py-3 text-sm text-link underline">Show {count("pass")} that passed</summary>
          <ul className="flex flex-col gap-4 pt-2">
            {checks.filter((c) => c.status === "pass").map((c) => (
              <CheckItem key={c.id} check={c} />
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function marked(line: SeenLine): ReactNode {
  const out: ReactNode[] = [];
  let at = 0;
  line.marks.forEach((m) => {
    out.push(line.text.slice(at, m.start));
    out.push(
      <mark key={m.start} className="rounded bg-warn px-0.5 text-warn-ink" title={GLYPH_LABELS[m.kind]}>
        {line.text.slice(m.start, m.end)}
        <span className="sr-only"> ({GLYPH_LABELS[m.kind]})</span>
      </mark>,
    );
    at = m.end;
  });
  out.push(line.text.slice(at));
  return out;
}

export function SeenText({ lines }: { lines: SeenLine[] }) {
  return (
    <FeatureCard collapsible title="What the ATS sees" status="Plain text · contact details masked · highlights mark likely trouble" className="min-w-0">
      <pre tabIndex={0} aria-label="Extracted resume text" className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded-[10px] bg-soft p-4 font-mono text-xs leading-relaxed">
        {lines.length === 0 ? "(nothing)" : null}
        {lines.map((line, i) => (
          <span key={i} className={`block ${line.heading ? "mt-3 font-bold" : ""}`}>
            {marked(line)}
            {line.heading === "unknown" ? <span className="ml-2 rounded bg-warn px-1 font-sans font-medium text-warn-ink">unrecognised heading</span> : null}
          </span>
        ))}
      </pre>
    </FeatureCard>
  );
}

const Missing = () => <span className="rounded bg-warn px-1.5 text-warn-ink">not found</span>;
const dates = (d: DateRange | null) => (d ? `${d.start}${d.end ? ` to ${d.end}` : ""}` : <Missing />);

function Rows({ caption, rows }: { caption: string; rows: [string, ReactNode][] }) {
  return (
    <table className="w-full table-fixed border-collapse text-sm">
      <caption className="pb-1 text-left font-semibold">{caption}</caption>
      <tbody>
        {rows.map(([label, value]) => (
          <tr key={label} className="border-t border-line align-top">
            <th scope="row" className="w-28 py-1.5 pr-2 text-left font-normal text-muted">{label}</th>
            <td className="break-words py-1.5">{value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ParsedFields({ report }: { report: AtsReport }) {
  const { contact, roles, education, projects } = report;
  return (
    <FeatureCard collapsible title="Parsed fields" status="What a form would likely be filled with" className="min-w-0">
      <Rows
        caption="Contact"
        rows={[
          ["Name", contact.name ?? <Missing />],
          ["Email", contact.email ?? <Missing />],
          ["Phone", contact.phone ?? <Missing />],
          ["Links", contact.links.length > 0 ? contact.links.join(", ") : <Missing />],
        ]}
      />
      {roles.map((r, i) => (
        <Rows
          key={i}
          caption={`Role ${i + 1}`}
          rows={[
            ["Company", r.company ?? <Missing />],
            ["Title", r.title ? `${r.title}${r.guessed ? " (guessed from its position)" : ""}` : <Missing />],
            ["Dates", r.dates ? dates(r.dates) : r.unreadableDate ? <>unreadable: {r.unreadableDate}</> : <Missing />],
            [
              "Bullets",
              r.bullets.length > 0 ? (
                <details>
                  <summary className="tap cursor-pointer">{r.bullets.length} read</summary>
                  <ul className="mt-1 list-disc pl-4">
                    {r.bullets.map((b, j) => (
                      <li key={j}>{b}</li>
                    ))}
                  </ul>
                </details>
              ) : (
                <Missing />
              ),
            ],
          ]}
        />
      ))}
      {education.map((e, i) => (
        <Rows key={i} caption={`Education ${i + 1}`} rows={[["School", e.school ?? <Missing />], ["Degree", e.degree ?? <Missing />], ["Date", dates(e.dates)]]} />
      ))}
      {projects.length > 0 ? <Rows caption="Projects" rows={projects.map((p, i) => [`${i + 1}`, `${p.name ?? "(no name)"} (${p.bullets} bullet${p.bullets === 1 ? "" : "s"})`])} /> : null}
    </FeatureCard>
  );
}
