import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { cardClass } from "@/components/ui/card";
import { projectReason } from "@/domain/best-project";
import type { FitSim, FitStatus, SkimLine } from "@/domain/job-fit-sim";
import type { FitRequest } from "@/app/job-fit/actions";
import type { FitDraft, FitProject, FitVariant } from "@/lib/job-fit-load";
import { ApplyFix } from "./apply-fix";

const STATUS: Record<FitStatus, { word: string; variant: BadgeVariant }> = {
  pass: { word: "Pass", variant: "active" },
  warn: { word: "Check", variant: "needs-you" },
  fail: { word: "Problem", variant: "failed" },
};

const LINE: Record<SkimLine["kind"], string> = {
  name: "font-semibold",
  education: "text-muted",
  role: "mt-2 font-medium",
  bullet: "ml-4 list-disc",
  skills: "mt-2",
};

export const fitSummary = (sim: FitSim) => {
  const count = (s: FitStatus) => sim.items.filter((i) => i.status === s).length;
  return `${count("pass")} pass, ${count("warn")} to check, ${count("fail")} ${count("fail") === 1 ? "problem" : "problems"}`;
};

function Variant({ variant }: { variant: FitVariant }) {
  const { sim } = variant;
  return (
    <div className="flex min-w-0 flex-col gap-4 break-words">
      <div>
        <h3 className="text-base font-semibold">{variant.label}</h3>
        <p className="text-sm text-muted">{fitSummary(sim)}</p>
      </div>
      <ul className="flex flex-col gap-3">
        {sim.items.map((item) => (
          <li key={item.id} className="flex items-start gap-3">
            <span className="w-20 shrink-0">
              <Badge variant={STATUS[item.status].variant}>{STATUS[item.status].word}</Badge>
            </span>
            <span className="min-w-0 text-sm">
              <span className="block font-medium">{item.label}</span>
              <span className="text-muted">{item.reason}</span>
            </span>
          </li>
        ))}
      </ul>
      <div className="text-sm">
        <h4 className="font-semibold">What a quick skim takes away</h4>
        <ul className="mt-1 ml-4 list-disc">
          {sim.takeaway.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </div>
      <details className="text-sm">
        <summary className="flex min-h-11 cursor-pointer items-center font-medium">The lines the eye hits first</summary>
        <ul className="flex flex-col gap-1">
          {sim.skim.map((line, i) => (
            <li key={i} className={LINE[line.kind]}>
              {line.text}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

const PLACE: Record<NonNullable<FitProject["tailored"]>, string> = {
  first: "Your tailored resume already leads with it.",
  lower: "Your tailored resume lists it below another project. There is no one-tap reorder for projects.",
  absent: "Your tailored resume leaves it out.",
};

/** The first variant is the one that would be uploaded, so the one fix and the gaps are taken from it. */
export function JobFitReport({ variants, request, draft, project }: { variants: FitVariant[]; request?: FitRequest; draft?: FitDraft; project?: FitProject | null }) {
  const main = variants[0];
  if (!main) return null;
  const { fix, gaps } = main.sim;
  return (
    <div className="flex flex-col gap-4">
      <section className={cardClass}>
        <h3 className="text-sm font-semibold text-muted">The one fix{variants.length > 1 ? ` (${main.label.toLowerCase()})` : ""}</h3>
        <p className="mt-1 text-base font-medium break-words">{fix.text}</p>
        {request?.applicationId ? <ApplyFix request={request} fix={fix} draft={draft} /> : null}
        {gaps.length > 0 ? (
          <div className="mt-3 text-sm">
            <h4 className="font-semibold">Honest gaps</h4>
            <ul className="ml-4 list-disc">
              {gaps.map((g) => (
                <li key={g.name}>
                  {g.name}
                  {g.preferred ? " (nice to have)" : ""}
                </li>
              ))}
            </ul>
            <p className="text-muted">Don&apos;t list these unless you have used them. A small project that does would count.</p>
          </div>
        ) : null}
      </section>
      {project ? (
        <section className={cardClass}>
          <h3 className="text-sm font-semibold text-muted">Best project for this job</h3>
          <p className="mt-1 text-base font-medium break-words">{project.name}</p>
          <p className="text-sm break-words">
            It {projectReason(project)}. {project.tailored ? PLACE[project.tailored] : ""}
          </p>
        </section>
      ) : null}
      <details className={cardClass}>
        <summary className="cursor-pointer py-2 text-sm">
          <span className="font-heading text-[1.0625rem] font-semibold">Full checklist</span>
          <span className="ml-2 text-muted">{fitSummary(main.sim)}</span>
        </summary>
        <div className={`mt-4 grid items-start gap-8 ${variants.length > 1 ? "lg:grid-cols-2" : ""}`}>
          {variants.map((v) => (
            <Variant key={v.id} variant={v} />
          ))}
        </div>
      </details>
      <p className="text-sm text-muted">
        A simple model of a six-second skim, not any company&apos;s screening. Reads your profile, not the uploaded file; technology names only.
      </p>
    </div>
  );
}
