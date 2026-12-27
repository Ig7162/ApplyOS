import { db } from "@/db";
import { demoSource, loadDemo } from "@/db/demo-mode";
import { getProfileFacts } from "@/db/tailored-resumes";
import type { SourceResume } from "@/domain/resume-facts";
import type { TailoredResume } from "@/domain/resume-tailor";
import { renderResumePdf } from "@/lib/resume-pdf";
import { verifySession } from "@/lib/session";

/** The saved profile in the template's shape, word for word. No GPA or location: the on-screen preview shows neither. */
function asTemplate(source: SourceResume): TailoredResume {
  const bullets = (list: { text: string }[]) => list.map(({ text }, i) => ({ text, modelText: text, original: text, source: i }));
  return {
    experience: source.experience.map((e) => ({ id: e.id, company: e.company, title: e.title, dates: e.dates, bullets: bullets(e.bullets) })),
    projects: source.projects.map((p) => ({ id: p.id, name: p.name, technologies: p.technologies, bullets: bullets(p.bullets) })),
    skills: source.skills,
    education: source.education.map((e) => ({ ...e, gpa: undefined })),
  };
}

const fileName = (fullName: string) => {
  const name = fullName.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[^A-Za-z0-9]+/g, "-").slice(0, 80).replace(/^-+|-+$/g, "");
  return name ? `${name}-Resume.pdf` : "Resume.pdf";
};

/**
 * The profile's resume preview as a PDF download, in the resume template. Rendered on request from the signed-in user's
 * own default profile; nothing is stored. Demo mode renders the demo identity. Content is personal data: never log it.
 */
export async function GET() {
  const { userId } = await verifySession();
  const profile = await getProfileFacts(db, userId);
  if (!profile) return new Response("Not found", { status: 404 });
  const demo = await loadDemo(db, userId);
  const source = demo.masker ? demoSource(profile.source, demo.masker) : profile.source;
  const { bytes } = await renderResumePdf(asTemplate(source), source.basics);
  return new Response(Buffer.from(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName(source.basics.fullName)}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
