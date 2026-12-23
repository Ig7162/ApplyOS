import Link from "next/link";
import { db } from "@/db";
import { getProfileFacts, isTailorAutoUse, isTailoringEnabled, listTailored } from "@/db/tailored-resumes";
import { workKey } from "@/domain/resume-facts";
import { FactsForm } from "./facts-form";
import { PdfPreview } from "./pdf-preview";

/** Server component for the profile page. `userId` must come from verifySession(). */
export async function ProfileTailoring({ userId }: { userId: string }) {
  const [enabled, autoUse, profile, tailored] = await Promise.all([isTailoringEnabled(db, userId), isTailorAutoUse(db, userId), getProfileFacts(db, userId), listTailored(db, userId)]);
  const work = (profile?.work ?? []).map((w) => {
    const key = workKey(w);
    const saved = profile?.facts.work.find((f) => f.key === key);
    return {
      key,
      label: `${w.title}, ${w.company}`,
      technologies: saved?.technologies.join(", ") ?? "",
      bullets: w.highlights.map((text) => ({ text, impact: saved?.impacts.find((i) => i.bullet === text)?.impact ?? "" })),
    };
  });
  const projects = (profile?.source.projects ?? []).map((p) => ({ name: p.name, technologies: p.technologies.join(", "), bullets: p.bullets }));
  return (
    <>
      <FactsForm key={JSON.stringify([work, projects])} enabled={enabled} autoUse={autoUse} hasProfile={profile !== null} work={work} projects={projects} />
      {tailored.length > 0 ? (
        <section aria-labelledby="tailored-list-title" className="flex flex-col gap-3">
          <h2 id="tailored-list-title" className="text-lg font-semibold">Tailored resumes</h2>
          <ul className="flex flex-col gap-4">
            {tailored.map((t) => (
              <li key={t.id} className="flex flex-col gap-2">
                <p className="text-sm">
                  {t.role} at {t.company} · {t.status === "APPROVED" ? "Approved" : "Draft"} ·{" "}
                  <Link className="underline" href={`/applications/${t.applicationId}/live`}>Review</Link>
                </p>
                <PdfPreview rowId={t.id} version={t.updatedAt.getTime()} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
