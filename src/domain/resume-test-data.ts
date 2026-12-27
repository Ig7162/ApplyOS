/** Fixtures shared by the tailored-resume tests. */
import { resumeDataSchema } from "@/db/types";
import { buildSourceResume, resumeFactsSchema, workKey } from "./resume-facts";

export const sampleResume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: {
    fullName: "Jane Doe",
    email: "jane@example.com",
    phone: "910-555-0100",
    location: { city: "Wilmington", region: "NC", country: "US", postalCode: "28403" },
    links: [{ label: "GitHub", url: "https://github.com/jane" }],
  },
  work: [
    { company: "Ohana", title: "Engineer Intern", startDate: "2026-06", endDate: null, highlights: ["Worked on CI with Playwright and GitHub Actions"] },
    { company: "Cafe", title: "Developer", startDate: "2024-01", endDate: "2025-05", highlights: ["Built a menu site for 300 users"] },
  ],
  education: [{ institution: "UNCW", degree: "BS", field: "Computer Science", gpa: "3.9" }],
  skills: [{ name: "Languages", keywords: ["TypeScript"] }],
});

export const sampleFacts = resumeFactsSchema.parse({
  work: [{ key: workKey(sampleResume.work[0]), technologies: ["GitHub Actions"], impacts: [{ bullet: sampleResume.work[0].highlights[0], impact: "cut CI time from 20 to 8 min" }] }],
});

export const sampleSource = () => buildSourceResume(sampleResume, sampleFacts);
export const samplePosting = "We need CI/CD, REST APIs, Kubernetes and TypeScript experience.";

export const sampleReply = (bullet: string, keywords: string[]) =>
  JSON.stringify({
    experience: [{ id: "w0", bullets: [{ source: 0, text: bullet }] }],
    projects: [],
    skills: keywords.length > 0 ? [{ name: "Skills", keywords }] : [],
  });
