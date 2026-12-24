import Link from "next/link";
import { Badge, badgeVariantFor } from "@/components/ui/badge";
import { cardClass } from "@/components/ui/card";
import { TabButton } from "@/components/ui/tabs";
import { db } from "@/db";
import { getProfileFacts, isTailorAutoUse, isTailoringEnabled, listTailored } from "@/db/tailored-resumes";
import { getCoverSettings } from "@/db/cover-letters";
import { CoverLetterSettings } from "@/components/cover-letter/cover-letter-settings";
import { workKey } from "@/domain/resume-facts";
import { hasNumber } from "@/domain/resume-numbers";
import { FactsForm } from "./facts-form";
import { ResumePreview } from "./resume-preview";
import { TailorSettings } from "./tailor-settings";

const h2 = "text-[1.0625rem] font-semibold";

/** The projects a tailored resume may draw on, read-only, for the Projects tab. */
export async function ProjectList({ userId }: { userId: string }) {
  const projects = (await getProfileFacts(db, userId))?.source.projects ?? [];
  return (
    <section aria-labelledby="projects-title" className={`${cardClass} flex flex-col gap-3`}>
      <h2 id="projects-title" className={h2}>Projects</h2>
      {projects.length === 0 ? <p className="text-sm text-muted">No projects yet.</p> : null}
      <ul className="flex flex-col divide-y divide-line">
        {projects.map((p) => (
          <li key={p.id} className="py-2.5 text-sm">
            <p className="font-medium">{p.name}</p>
            <p className="text-muted">{p.technologies.join(", ") || "No technologies listed"} · {p.bullets.length} {p.bullets.length === 1 ? "bullet" : "bullets"}</p>
          </li>
        ))}
      </ul>
      <TabButton tab="resume" className="inline-flex min-h-11 items-center self-start text-sm font-medium text-link underline">
        Edit projects under Resume
      </TabButton>
    </section>
  );
}

/**
 * Server component for the Resume tab: the preview and `upload` on the left, tailoring on the right, facts below.
 * `userId` must come from verifySession().
 */
export async function ProfileTailoring({ userId, upload }: { userId: string; upload: React.ReactNode }) {
  const [coverSettings, enabled, autoUse, profile, tailored] = await Promise.all([getCoverSettings(db, userId), isTailoringEnabled(db, userId), isTailorAutoUse(db, userId), getProfileFacts(db, userId), listTailored(db, userId)]);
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
  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <section aria-labelledby="preview-title" className="flex flex-col gap-3">
          <h2 id="preview-title" className="text-lg font-semibold">Default resume</h2>
          {profile ? (
            <div className={`${cardClass} sm:p-7`}>
              <ResumePreview source={profile.source} />
              <p className="mt-3 text-center text-xs text-muted">Built from your saved profile. The uploaded file may differ.</p>
            </div>
          ) : (
            <p className="text-sm text-muted">Save your profile to see a preview.</p>
          )}
          {upload}
        </section>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <TailorSettings enabled={enabled} autoUse={autoUse} />
        <CoverLetterSettings settings={coverSettings} />
        <section aria-labelledby="tailored-list-title" className={`${cardClass} flex flex-col gap-3`}>
          <h2 id="tailored-list-title" className={h2}>Recent tailored resumes</h2>
          {tailored.length === 0 ? <p className="text-sm text-muted">None yet. Open an application and choose Tailor resume, or switch tailoring on above.</p> : null}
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
        </section>
        {unmeasured > 0 ? (
          <section aria-labelledby="stronger-title" className="flex flex-col gap-2 rounded-2xl border border-line-strong bg-soft p-5">
            <h2 id="stronger-title" className={h2}>Make your resume stronger</h2>
            <p className="text-sm">{unmeasured} {unmeasured === 1 ? "bullet has" : "bullets have"} no number. Adding one is optional; numbers already in your bullets are used as they are.</p>
            <a href="#facts" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-link underline">Add metrics</a>
          </section>
        ) : null}
      </div>

      <div className="min-w-0 xl:col-span-2">
        <FactsForm key={JSON.stringify([work, projects])} hasProfile={profile !== null} work={work} projects={projects} />
      </div>
    </div>
  );
}
