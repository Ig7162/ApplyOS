import { db } from "@/db";
import { getProfileFacts, isTailoringEnabled } from "@/db/tailored-resumes";
import { workKey } from "@/domain/resume-facts";
import { FactsForm } from "./facts-form";

/** Server component for the profile page. `userId` must come from verifySession(). */
export async function ProfileTailoring({ userId }: { userId: string }) {
  const [enabled, profile] = await Promise.all([isTailoringEnabled(db, userId), getProfileFacts(db, userId)]);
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
  return <FactsForm key={JSON.stringify([work, projects])} enabled={enabled} hasProfile={profile !== null} work={work} projects={projects} />;
}
