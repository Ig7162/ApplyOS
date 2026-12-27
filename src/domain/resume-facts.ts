import { z } from "zod";
import type { ResumeData } from "@/db/types";

/**
 * Facts the user adds for tailoring (stored in `resume_facts`, not in `resume_data`, so saving the profile form never
 * drops them), and the merge of both into the only data a tailored resume may draw on.
 */

const short = z.string().trim().max(300);
const technologies = z.array(z.string().trim().min(1).max(40)).max(25).default([]);

export const resumeFactsSchema = z.object({
  work: z
    .array(z.object({ key: z.string().max(400), technologies, impacts: z.array(z.object({ bullet: z.string().max(2000), impact: short })).max(50).default([]) }))
    .max(30)
    .default([]),
  projects: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(100),
        technologies,
        bullets: z.array(z.object({ text: z.string().trim().min(1).max(600), impact: short.default("") })).max(15).default([]),
      }),
    )
    .max(10)
    .default([]),
});
export type ResumeFacts = z.infer<typeof resumeFactsSchema>;
export const EMPTY_RESUME_FACTS: ResumeFacts = resumeFactsSchema.parse({});

export const workKey = (w: { company: string; title: string; startDate: string }): string => `${w.company}|${w.title}|${w.startDate}`.toLowerCase();

export interface SourceBullet {
  text: string;
  impact: string;
}
export interface SourceEntry {
  id: string;
  technologies: string[];
  bullets: SourceBullet[];
}
export interface SourceJob extends SourceEntry {
  company: string;
  title: string;
  dates: string;
  location?: string;
}
export interface SourceProject extends SourceEntry {
  name: string;
  url?: string;
}
export interface SourceResume {
  basics: ResumeData["basics"];
  experience: SourceJob[];
  projects: SourceProject[];
  skills: ResumeData["skills"];
  education: ResumeData["education"];
  certifications: ResumeData["certifications"];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function formatMonth(value: string): string {
  const [year, month] = value.split("-");
  return `${MONTHS[Number(month) - 1] ?? ""} ${year}`.trim();
}

export function buildSourceResume(resume: ResumeData, facts: ResumeFacts): SourceResume {
  const experience: SourceJob[] = [...resume.work]
    .sort((a, b) => b.startDate.localeCompare(a.startDate))
    .map((w, i) => {
      const f = facts.work.find((x) => x.key === workKey(w));
      return {
        id: `w${i}`,
        company: w.company,
        title: w.title,
        ...(w.location ? { location: w.location } : {}),
        dates: `${formatMonth(w.startDate)} - ${w.endDate ? formatMonth(w.endDate) : "Present"}`,
        technologies: f?.technologies ?? [],
        bullets: w.highlights.map((text) => ({ text, impact: f?.impacts.find((x) => x.bullet === text)?.impact ?? "" })),
      };
    });

  const fromFacts = facts.projects.map((p) => ({ name: p.name, technologies: p.technologies, bullets: p.bullets }));
  const fromResume = resume.projects
    .filter((p) => !fromFacts.some((f) => f.name.toLowerCase() === p.name.toLowerCase()))
    .map((p) => ({
      name: p.name,
      technologies: [],
      bullets: (p.highlights.length > 0 ? p.highlights : p.description ? [p.description] : []).map((text) => ({ text, impact: "" })),
    }));
  const projects: SourceProject[] = [...fromFacts, ...fromResume].map((p, i) => {
    const url = resume.projects.find((r) => r.name.toLowerCase() === p.name.toLowerCase())?.url;
    return { id: `p${i}`, ...p, ...(url ? { url } : {}) };
  });

  return { basics: resume.basics, experience, projects, skills: resume.skills, education: resume.education, certifications: resume.certifications };
}

/**
 * What may back a technology named in ONE bullet: that bullet's own words and impact fact, plus a project's own
 * technology list. A job's technology list never counts: it does not say which work used what.
 */
export function bulletBacking(entry: SourceEntry, index: number): string {
  const bullet = entry.bullets[index];
  if (!bullet) return "";
  const project = !("company" in entry);
  return [bullet.text, bullet.impact, ...(project ? entry.technologies : [])].join("\n");
}

/** Everything the candidate has said about themselves, as one string, for support checks. */
export function sourceText(source: SourceResume): string {
  const entries = [...source.experience, ...source.projects];
  return [
    source.basics.summary ?? "",
    ...source.experience.flatMap((e) => [e.company, e.title]),
    ...source.projects.map((p) => p.name),
    ...entries.flatMap((e) => [...e.technologies, ...e.bullets.flatMap((b) => [b.text, b.impact])]),
    ...source.skills.flatMap((s) => [s.name, ...s.keywords]),
    ...source.education.flatMap((e) => [e.institution, e.degree ?? "", e.field ?? ""]),
    ...source.certifications.map((c) => c.name),
  ].join("\n");
}
