import { describe, expect, it } from "vitest";
import type { AiContext } from "./ai-answer";
import {
  checkLetterReply, composeLetter, confirmClaim, hasLetterErrors, isCoverLetterField, lintLetter, templateParagraphs, wordCount, buildLetterMessages, type LetterContent,
} from "./cover-letter";
import { draftEvidence } from "./draft-claims";
import type { ResumeData } from "@/db/types";

const resume: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Acme Widgets", title: "Software Intern", startDate: "2026-06", endDate: null, highlights: ["Built a build pipeline in TypeScript that cut release time by 40%"] }],
  education: [{ institution: "University of North Carolina Wilmington", degree: "B.S.", field: "Computer Science" }],
  skills: [{ name: "Languages", keywords: ["TypeScript", "Python"] }], certifications: [], projects: [],
};
const evidence = draftEvidence(resume);
const posting = "Globex builds scheduling software for hospitals. You will work on Globex Planner with our platform team.";
const check = { evidence, company: "Globex", role: "Software Engineer", posting, brief: null };

export const GOOD = [
  "I am applying for the Software Engineer position at Globex. I study Computer Science at the University of North Carolina Wilmington, and I enjoy building tools that other people rely on every day. The posting says Globex builds scheduling software for hospitals, and that is work I would like to help with.",
  "As a Software Intern at Acme Widgets, I built a build pipeline in TypeScript that cut release time by 40%. The work taught me to measure a problem before changing anything, to keep each change small enough to review, and to write down why a decision was made so the next person could follow it without asking me.",
  "I would bring the same habits to your team. I ask questions early, I test what I write, and I would rather ship a plain solution that others can maintain than a clever one that only I understand. When something breaks, I would sooner say so quickly than hide it.",
  "I would welcome the chance to talk about how I could help. Thank you for your time and consideration, and for reading this far into my application.",
];
const reply = (paragraphs: string[]) => JSON.stringify({ paragraphs });

describe("detection", () => {
  it("finds cover letter file and text fields", () => {
    expect(isCoverLetterField({ label: "Cover Letter", kind: "file" })).toBe(true);
    expect(isCoverLetterField({ label: "Cover letter *", kind: "textarea" })).toBe(true);
    expect(isCoverLetterField({ label: "Unlabelled upload", kind: "file", zone: "cover" })).toBe(true);
  });
  it("leaves other fields alone", () => {
    for (const label of ["Resume/CV or cover letter", "Why do you want to work here?", "Link to your cover letter", "Do not include a cover letter; tell us about a project"]) {
      expect(isCoverLetterField({ label, kind: "textarea" }), label).toBe(false);
    }
    expect(isCoverLetterField({ label: "Cover Letter", kind: "text" })).toBe(false);
    expect(isCoverLetterField({ label: "Resume", kind: "file", zone: "resume" })).toBe(false);
  });
});

describe("honesty", () => {
  it("accepts a letter built from the data", () => {
    expect(checkLetterReply(reply(GOOD), check)).toEqual({ kind: "OK", paragraphs: GOOD });
  });
  it.each([
    ["an unsupported technology", "I have run Kubernetes clusters in production for a long while.", "UNSUPPORTED_TECH"],
    ["an unsupported number", "I have led 12 releases on my own.", "UNSUPPORTED_NUMBER"],
    ["a technology tied to the wrong job", "During my internship I wrote Python services.", "UNSUPPORTED_ATTRIBUTION"],
    ["an invented company fact", "I admire your recent expansion of satellite logistics across Europe.", "COMPANY"],
    ["an invented name", "I have followed the work on Falcon closely.", "NAME"],
    ["a placeholder", "I saw this role on [job board].", "CONTENT"],
    ["contact details", "Reach me at zelda.q@example.test any time.", "CONTENT"],
    ["a link", "My work is at https://example.test/me for review.", "CONTENT"],
  ])("refuses %s", (_name, extra, code) => {
    const out = checkLetterReply(reply([GOOD[0]!, `${GOOD[1]} ${extra}`, GOOD[2]!]), check);
    expect(out.kind).toBe("REFUSED");
    if (out.kind === "REFUSED") expect(out.codes).toContain(code);
  });
  it("refuses a short or unreadable reply", () => {
    expect(checkLetterReply("not json", check)).toMatchObject({ kind: "REFUSED", codes: ["UNREADABLE"] });
    expect(checkLetterReply(reply(["Hello.", "Hi.", "Bye."]), check)).toMatchObject({ kind: "REFUSED", codes: ["LENGTH"] });
  });
  it("never sends links or saved answers, and names what was refused on the second ask", () => {
    const candidate: AiContext["candidate"] = { name: "Z", experience: [], education: [], skills: [], projects: [], certifications: [], links: ["https://github.com/zq"], commonAnswers: { pronouns: "they/them" } };
    const messages = buildLetterMessages({ candidate, company: "Globex", role: "Engineer", posting, brief: null }, ["I know Rust."]);
    const all = messages.map((m) => m.content).join("\n");
    expect(all).not.toContain("github.com");
    expect(all).not.toContain("they/them");
    expect(all).toContain("I know Rust.");
  });
  it("has a template made only of profile facts", () => {
    const candidate: AiContext["candidate"] = { name: "Zelda Quimby", experience: resume.work.map((w) => ({ company: w.company, title: w.title, start: w.startDate, end: "present", highlights: w.highlights })), education: resume.education, skills: [], projects: [], certifications: [], links: [], commonAnswers: {} };
    const text = composeLetter(templateParagraphs(candidate, "Globex", "Software Engineer"), "Zelda Quimby");
    expect(text).toContain("Software Intern at Acme Widgets");
    expect(wordCount(text)).toBeGreaterThan(40);
    const lint = lintLetter({ text, modelText: text, source: "TEMPLATE", confirmations: [] }, { evidence, job: { company: "Globex", title: "Software Engineer" }, links: [] });
    expect(lint.issues.map((i) => i.code)).toEqual(["TEMPLATE"]);
  });
});

describe("lint", () => {
  const job = { company: "Globex", title: "Software Engineer" };
  const content = (text: string, modelText = text): LetterContent => ({ text, modelText, source: "AI", confirmations: [] });
  it("makes a model claim an error and typed text a warning, both confirmable", () => {
    const claim = "I know Kubernetes well.";
    expect(lintLetter(content(claim), { evidence, job, links: [] }).issues[0]).toMatchObject({ severity: "error", code: "UNSUPPORTED_TECH" });
    const typed = content(claim, "Something else.");
    const lint = lintLetter(typed, { evidence, job, links: [] });
    expect(lint.issues[0]).toMatchObject({ severity: "warning" });
    const confirmed = confirmClaim(content(claim), lintLetter(content(claim), { evidence, job, links: [] }), claim, "UNSUPPORTED_TECH")!;
    const after = lintLetter(confirmed, { evidence, job, links: [] });
    expect(hasLetterErrors(after)).toBe(false);
    expect(after.issues[0]!.severity).toBe("claim");
  });
  it("never lets a placeholder be confirmed, and allows the user's own link", () => {
    const c = content("See [company] news.");
    const lint = lintLetter(c, { evidence, job, links: [] });
    expect(confirmClaim(c, lint, "See [company] news.", "PLACEHOLDER")).toBeNull();
    expect(lintLetter(content("Sincerely,\nZelda\nhttps://github.com/zq"), { evidence, job, links: ["https://github.com/zq"] }).issues).toEqual([]);
  });
});
