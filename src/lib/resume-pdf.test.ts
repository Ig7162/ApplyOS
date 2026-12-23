import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { sampleResume } from "@/domain/resume-test-data";
import { buildSourceResume, resumeFactsSchema } from "@/domain/resume-facts";
import { assembleTailored, type TailoredResume } from "@/domain/resume-tailor";
import { layoutResume, PAGE, renderResumePdf, templateSkills, type ResumeLayout } from "./resume-pdf";

const basics = {
  ...sampleResume.basics,
  links: [
    { label: "GitHub", url: "https://github.com/jane" },
    { label: "LinkedIn", url: "https://www.linkedin.com/in/jane-doe/" },
  ],
};
const bullets = (...texts: string[]) => texts.map((text, source) => ({ text, modelText: text, original: text, source }));
const long = "Architected a TypeScript service on PostgreSQL and Redis that queues background work, cutting median processing latency from 900 ms to 200 ms across 12 workflows";
const job = (id: string, company: string) => ({ id, company, title: "Software Engineer Intern", dates: "Jun 2026 - Present", location: "Wilmington, NC", bullets: bullets(long, long, long) });
const project = (id: string, name: string) => ({ id, name, technologies: ["TypeScript", "Next.js", "Docker"], bullets: bullets(long, long) });

const resume: TailoredResume = {
  summary: "A summary the template has no section for.",
  experience: [job("w0", "Ohana"), job("w1", "Cafe")],
  projects: [project("p0", "Queue Runner"), project("p1", "Menu Site"), project("p2", "Classifier")],
  skills: [
    { name: "Programming Languages", keywords: ["TypeScript", "Python"] },
    { name: "Frameworks", keywords: ["Next.js"] },
    { name: "Tools", keywords: ["Docker"] },
    { name: "Concepts", keywords: ["CI/CD", "REST APIs"] },
  ],
  education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science", endDate: "2026-12", gpa: "3.9" }],
};
const now = new Date(2026, 11, 22);
const find = (l: ResumeLayout, text: string) => {
  const hit = l.texts.find((t) => t.text === text);
  if (!hit) throw new Error(`not laid out: ${text}`);
  return hit;
};
const lineAt = (l: ResumeLayout, y: number, page = 0) => l.texts.filter((t) => t.page === page && t.y === y).map((t) => t.text).join("");

describe("resume PDF layout", () => {
  it("fits two jobs, three projects, skills and education on one US Letter page", async () => {
    const pdf = await renderResumePdf(resume, basics);
    expect(pdf.pages).toBe(1);
    const page = (await PDFDocument.load(pdf.bytes)).getPage(0);
    expect(page.getSize()).toEqual({ width: PAGE.width, height: PAGE.height });
    expect(page.node.Annots()?.size()).toBe(3);
  });

  it("follows the template outline", async () => {
    const l = await layoutResume(resume, basics, now);
    const headings = l.rules.map((r) => l.texts.filter((t) => t.y > r.y && t.y - r.y < 4).map((t) => t.text).join(""));
    expect(headings).toEqual(["EDUCATION", "EXPERIENCE", "PROJECTS", "TECHNICAL SKILLS"].map((h) => expect.stringMatching(new RegExp(`^${h}$`, "i"))));
    for (const r of l.rules) expect([r.x1, r.x2]).toEqual([PAGE.margin, PAGE.width - PAGE.margin]);
    expect(lineAt(l, find(l, "jane@example.com").y)).toBe("910-555-0100 | jane@example.com | linkedin.com/in/jane-doe | github.com/jane");
    expect(l.texts.some((t) => t.text.includes("A summary"))).toBe(false);
  });

  it("puts dates flush right", async () => {
    const l = await layoutResume(resume, basics, now);
    for (const text of ["Expected December 2026", "Jun 2026 – Present"]) {
      const t = find(l, text);
      expect(t.x + t.width).toBeCloseTo(PAGE.width - PAGE.margin, 5);
    }
    for (const t of l.texts) expect(t.x + t.width).toBeLessThanOrEqual(PAGE.width - PAGE.margin + 0.001);
  });

  it("prints no location anywhere", async () => {
    const l = await layoutResume(resume, { ...basics, location: { city: "Raleigh", region: "NC", country: "US" } }, now);
    const lines = l.texts.map((t) => lineAt(l, t.y, t.page)).join("\n");
    expect(lines).toContain("Software Engineer Intern");
    expect(lines).not.toMatch(/Wilmington, NC|Raleigh|\bNC\b/);
  });

  it("writes the education, project and skill lines", async () => {
    const l = await layoutResume(resume, basics, now);
    expect(find(l, "BS in Computer Science (GPA: 3.90 / 4.00)").font).toBe("italic");
    expect(lineAt(l, find(l, "Queue Runner").y)).toBe("Queue Runner | TypeScript, Next.js, Docker");
    expect(lineAt(l, find(l, "Technologies:").y)).toBe("Technologies: Next.js, Docker");
    expect((await layoutResume(resume, basics, new Date(2027, 0, 5))).texts.some((t) => t.text === "December 2026")).toBe(true);
  });

  it("aligns wrapped bullet lines with the bullet text", async () => {
    const l = await layoutResume(resume, basics, now);
    const dot = l.texts.find((t) => t.text === "•");
    const [first, second] = l.texts.filter((t) => dot && t.y <= dot.y && t.text !== "•");
    expect(second.x).toBe(first.x);
    expect(first.x).toBeGreaterThan(dot?.x ?? Infinity);
  });

  it("continues on a second page instead of shrinking below 9.5pt", async () => {
    const l = await layoutResume({ ...resume, experience: Array.from({ length: 8 }, (_, i) => job(`w${i}`, `Company ${i}`)) }, basics, now);
    expect(l.pages).toBeGreaterThan(1);
    expect(l.bodySize).toBeGreaterThanOrEqual(9.5);
    for (const t of l.texts) expect(t.y).toBeGreaterThanOrEqual(PAGE.margin);
  });

  it("folds common skill group names into the template labels", () => {
    expect(templateSkills([{ name: "Soft Skills", keywords: ["Writing"] }, { name: "Developer Tools", keywords: ["Git"] }, { name: "languages", keywords: ["Go"] }])).toEqual([
      { label: "Languages", keywords: ["Go"] },
      { label: "Technologies", keywords: ["Git"] },
      { label: "Soft Skills", keywords: ["Writing"] },
    ]);
  });

  it("gets job location and project technologies from the profile, not the model", () => {
    const source = buildSourceResume(
      { ...sampleResume, work: [{ ...sampleResume.work[0], location: "Wilmington, NC" }] },
      resumeFactsSchema.parse({ projects: [{ name: "Site", technologies: ["React"], bullets: [{ text: "Built a site" }] }] }),
    );
    const out = assembleTailored(source, { experience: [], projects: [], skills: [] });
    expect(out.experience[0].location).toBe("Wilmington, NC");
    expect(out.projects[0].technologies).toEqual(["React"]);
  });
});
