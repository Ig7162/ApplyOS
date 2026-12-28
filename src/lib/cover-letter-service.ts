/** Ties the cover letter rules to storage, for the worker and the server actions. */
import type { Db } from "@/db/application-transitions";
import { getCoverLetter, getCoverSubject, updateLetter, type CoverSubject } from "@/db/cover-letters";
import { cleanLetterText, confirmClaim, hasLetterErrors, lintLetter, type CoverLetterSettings, type LetterContent, type LetterLint } from "@/domain/cover-letter";
import { draftEvidence, type DraftEvidence } from "@/domain/draft-claims";
import { realPosting } from "@/domain/job-posting";
import type { ResumeData } from "@/db/types";
import { renderLetterPdf } from "./resume-pdf";

/** The profile's evidence, plus the bullets of the approved tailored resume for the same job or project. */
export function letterEvidence(subject: CoverSubject): DraftEvidence {
  const tailored = subject.tailored;
  const extra = tailored ? [...tailored.experience, ...tailored.projects].flatMap((e) => e.bullets.map((b) => b.text)) : [];
  const evidence = draftEvidence(subject.resume, subject.facts, extra);
  return {
    projects: evidence.projects.map((p) => ({
      ...p,
      backing: [p.backing, ...(tailored?.projects.filter((e) => e.name === p.name).flatMap((e) => e.bullets.map((b) => b.text)) ?? [])].join("\n"),
    })),
    all: evidence.all,
    own: [evidence.own, ...extra].join("\n"),
    studies: evidence.studies,
    roles: evidence.roles.map((role) => ({
      ...role,
      backing: [role.backing, ...(tailored?.experience.filter((e) => e.company === role.company && e.title === role.title).flatMap((e) => e.bullets.map((b) => b.text)) ?? [])].join("\n"),
    })),
  };
}

/** The user's own https links, GitHub and portfolio first. */
export function letterLinks(resume: ResumeData): string[] {
  const rank = (u: string) => (/github\.com/i.test(u) ? 0 : /linkedin\.com/i.test(u) ? 2 : 1);
  return resume.basics.links.map((l) => l.url).filter((u) => /^https?:\/\//i.test(u)).sort((a, b) => rank(a) - rank(b));
}

export const lintFor = (content: LetterContent, subject: CoverSubject): LetterLint =>
  lintLetter(content, { evidence: letterEvidence(subject), job: { company: subject.company, title: subject.role }, links: letterLinks(subject.resume) });

export const postingFor = (subject: CoverSubject, captured?: string): string => realPosting(captured || subject.posting, subject.company);

export type ReviewResult = { ok: true; version: number } | { ok: false; reason: "NOT_FOUND" | "CHANGED" | "ERRORS" };

/** An edit, a confirmation, approval or rejection of the version on screen. Any edit makes it a DRAFT again. */
export async function reviewLetter(
  db: Db,
  input: { userId: string; applicationId: string; expectedVersion: number; text?: string; confirm?: { sentence: string; code: string }; action?: "approve" | "reject" },
): Promise<ReviewResult> {
  const { userId, applicationId, expectedVersion } = input;
  const [row, subject] = await Promise.all([getCoverLetter(db, userId, applicationId), getCoverSubject(db, userId, applicationId)]);
  if (!row?.content || !subject) return { ok: false, reason: "NOT_FOUND" };
  if (row.version !== expectedVersion) return { ok: false, reason: "CHANGED" };
  let content = row.content;
  if (input.text !== undefined) {
    const text = cleanLetterText(input.text);
    const kept = content.confirmations.filter((c) => text.includes(c.sentence));
    content = { ...content, text, confirmations: kept };
  }
  if (input.confirm) {
    const next = confirmClaim(content, lintFor(content, subject), input.confirm.sentence, input.confirm.code);
    if (!next) return { ok: false, reason: "NOT_FOUND" };
    content = next;
  }
  const lint = lintFor(content, subject);
  if (input.action === "approve" && (hasLetterErrors(lint) || content.text === "")) return { ok: false, reason: "ERRORS" };
  const status = input.action === "approve" ? "APPROVED" : input.action === "reject" ? "REJECTED" : "DRAFT";
  const version = await updateLetter(db, { userId, applicationId, expectedVersion, content, lint, status });
  return version === null ? { ok: false, reason: "CHANGED" } : { ok: true, version };
}

const fileSafe = (name: string) => name.normalize("NFKD").replace(/[^A-Za-z0-9 _-]/g, "").trim().replace(/\s+/g, "_").slice(0, 60);

/** What goes on a form: the text, and the same text as a one-page PDF. */
export async function letterPayload(text: string, resume: ResumeData, settings: CoverLetterSettings) {
  const pdf = await renderLetterPdf(text, resume.basics, { contact: settings.includeContact });
  return {
    text,
    file: { name: `${fileSafe(resume.basics.fullName) || "Candidate"}_Cover_Letter.pdf`, mimeType: "application/pdf", buffer: Buffer.from(pdf.bytes) },
  };
}
