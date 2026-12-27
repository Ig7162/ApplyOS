import Link from "next/link";
import { Badge, badgeVariantFor } from "@/components/ui/badge";
import { FeatureCard } from "@/components/ui/feature-card";
import { db } from "@/db";
import { getProfileFacts, listTailored } from "@/db/tailored-resumes";
import { workKey } from "@/domain/resume-facts";
import { hasNumber } from "@/domain/resume-numbers";
import { FactsForm } from "./facts-form";
import { ResumePreview } from "./resume-preview";

/**
 * Server component for the folded parts of the Experience tab: the facts tailored resumes draw on (projects included),
 * the resume preview and the recent tailored versions. `userId` must come from verifySession().
 */
export async function ResumeDetails({ userId }: { userId: string }) {
  const [profile, tailored] = await Promise.all([getProfileFacts(db, userId), listTailored(db, userId)]);
  const work = (profile?.work ?? []).map((w) => {
    const key = workKey(w);
    const saved = profile?.facts.work.find((f) => f.key === key);
    return {
      key,
      label: `${w.title}, ${w.company}`,
      technologies: saved?.technologies ?? [],
      bullets: w.highlights.map((text) => ({ text, impact: saved?.impacts.find((i) => i.bullet === text)?.impact ?? "" })),
    };
  });
  const projects = (profile?.source.projects ?? []).map((p) => ({ name: p.name, technologies: p.technologies, bullets: p.bullets }));
  const unmeasured = [...work, ...projects].flatMap((e) => e.bullets).filter((b) => !hasNumber(b.text) && !hasNumber(b.impact)).length;
  const names = projects.map((p) => p.name).filter(Boolean);
  return (
    <>
      <FeatureCard
        collapsible
        id="facts"
        title="Projects and facts"
        status={`${names.length} ${names.length === 1 ? "project" : "projects"}${unmeasured > 0 ? ` · ${unmeasured} ${unmeasured === 1 ? "bullet has" : "bullets have"} no number (optional)` : ""}`}
      >
        <FactsForm key={JSON.stringify([work, projects])} hasProfile={profile !== null} work={work} projects={projects} />
      </FeatureCard>
      {profile ? (
        <FeatureCard collapsible title="Resume preview" status="Built from your saved profile. The uploaded file may differ.">
          <ResumePreview source={profile.source} />
        </FeatureCard>
      ) : null}
      <FeatureCard collapsible title="Tailored resumes so far" status={tailored.length === 0 ? "None yet" : `${tailored.length} recent`}>
        {tailored.length === 0 ? <p className="text-sm text-muted">Open an application and choose Tailor resume, or switch tailoring on under Automation.</p> : null}
        <ul className="flex flex-col divide-y divide-line">
          {tailored.map((t) => (
            <li key={t.id} className="flex flex-col gap-1 py-2.5">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 text-sm font-medium">{t.company} · {t.role}</p>
                <Badge variant={badgeVariantFor(t.status)}>{t.status !== "APPROVED" ? "Ready to review" : t.autoApproved ? "Used automatically" : "Approved"}</Badge>
              </div>
              <p className="flex gap-4 text-sm font-medium">
                <a className="inline-flex min-h-11 items-center text-link underline" href={`/api/tailored-resumes/${t.id}/preview?v=${t.updatedAt.getTime()}`} target="_blank" rel="noopener noreferrer">
                  Preview<span className="sr-only"> resume for {t.company}</span>
                </a>
                <Link className="inline-flex min-h-11 items-center text-link underline" href={`/applications/${t.applicationId}/live#tailored-resume`}>
                  {t.status === "APPROVED" ? "Open" : "Review"}<span className="sr-only"> resume for {t.company}</span>
                </Link>
              </p>
            </li>
          ))}
        </ul>
      </FeatureCard>
    </>
  );
}
