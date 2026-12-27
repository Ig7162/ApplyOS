import { deflateRawSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BASE_SOURCE, getPostingText, listPostingChoices, listResumeSources } from "@/db/ats-mirror";
import * as schema from "@/db/schema";
import { analyzeResume, isScanned } from "@/domain/ats-mirror";
import { createTestDb, seedApplication } from "@/test/pglite";
import { extractDocx, extractPdf } from "./ats-extract";
import { loadResume } from "./ats-mirror-load";
import { renderResumePdf } from "./resume-pdf";
import { LocalDiskStorage, newResumeKey } from "./storage";

const basics = { fullName: "Jordan Avery", email: "jordan@example.com", phone: "910-555-1234", location: { country: "US" }, links: [{ label: "GitHub", url: "https://github.com/javery" }] };
const tailored = {
  education: [{ institution: "UNC Wilmington", degree: "BS", field: "Computer Science", endDate: "2026-12" }],
  experience: [{ id: "w0", company: "Acme Robotics", title: "Software Engineer Intern", dates: "Jun 2026 - Present", bullets: [{ source: 0, text: "Built a deployment pipeline with GitHub Actions that cut release time in half and removed a whole class of manual mistakes for the team" }] }],
  projects: [{ id: "p0", name: "Tracker", technologies: ["React"], bullets: [{ source: 0, text: "Shipped a tracker used by 40 students" }] }],
  skills: [{ name: "Languages", keywords: ["TypeScript", "Python"] }],
};
const render = async () => (await renderResumePdf(tailored as never, basics as never)).bytes;

/** A minimal zip with deflated entries. */
function zip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(entry, n);
    offset += 30 + n.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...central, end]));
}

describe("extraction", () => {
  it("reads the app's own PDF layout cleanly", async () => {
    const doc = await extractPdf(await render());
    expect(doc.links).toContain("mailto:jordan@example.com");
    const report = analyzeResume(doc);
    expect(report.headings.map((h) => h.section)).toEqual(["education", "experience", "projects", "skills"]);
    expect(report.roles).toEqual([expect.objectContaining({ company: "Acme Robotics", title: "Software Engineer Intern" })]);
    expect(report.roles[0].bullets).toHaveLength(1);
    expect(report.roles[0].bullets[0]).toContain("for the team");
    expect(report.checks.filter((c) => c.status === "fail" || c.status === "warn")).toEqual([]);
  });

  it("treats a page with no text as scanned", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    expect(isScanned(await extractPdf(await pdf.save()))).toBe(true);
  });

  it("reads DOCX paragraphs, bullets, headers, tables, columns and text boxes", () => {
    const p = (text: string, pr = "") => `<w:p><w:pPr>${pr}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
    const body = [
      p("Jordan Avery"),
      p("Experience", '<w:pStyle w:val="Heading1"/>'),
      '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9000"/></w:tabs></w:pPr><w:r><w:t>Acme</w:t></w:r><w:r><w:tab/><w:t>Jun 2026 - Present</w:t></w:r></w:p>',
      p("Developer"),
      p("Built R&amp;D tools", "<w:numPr/>"),
      `<w:tbl><w:tr><w:tc>${p("cell")}</w:tc></w:tr></w:tbl>`,
      `<w:p><w:r><w:txbxContent>${p("hidden box")}</w:txbxContent></w:r></w:p>`,
      '<w:sectPr><w:cols w:num="2"/></w:sectPr>',
    ].join("");
    const doc = extractDocx(zip({ "word/document.xml": `<w:document><w:body>${body}</w:body></w:document>`, "word/header1.xml": p("jordan@example.com") }));
    expect(doc).toMatchObject({ tables: 1, textBoxes: 1, declaredColumns: 2, headerFooter: ["jordan@example.com"] });
    expect(doc.paragraphs.map((x) => x.text)).toContain("Acme\tJun 2026 - Present");
    expect(JSON.stringify(doc.paragraphs)).not.toContain("hidden box");
    const report = analyzeResume(doc);
    expect(report.roles[0]).toMatchObject({ company: "Acme", title: "Developer", bullets: ["Built R&D tools"] });
  });

  it("refuses something that is not a Word document", () => {
    expect(() => extractDocx(zip({ "other.txt": "x" }))).toThrow();
    expect(() => extractDocx(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow();
  });
});

describe("ownership", () => {
  let t: Awaited<ReturnType<typeof createTestDb>>;
  let dir: string;
  let storage: LocalDiskStorage;
  beforeAll(async () => {
    t = await createTestDb();
    dir = await mkdtemp(path.join(tmpdir(), "ats-"));
    storage = new LocalDiskStorage(dir);
  });
  afterAll(async () => {
    await t.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function seed() {
    const s = await seedApplication(t.db);
    const key = newResumeKey(s.user.id, "pdf");
    await storage.put(key, await render());
    await t.db.update(schema.candidateProfiles).set({ baseResumeKey: key }).where(eq(schema.candidateProfiles.id, s.profile.id));
    await t.db.insert(schema.applicationTailoring).values({ applicationId: s.app.id, userId: s.user.id, postingText: "TypeScript role" });
    const [approved] = await t.db
      .insert(schema.tailoredResumes)
      .values({ userId: s.user.id, applicationId: s.app.id, status: "APPROVED", content: tailored as never, lint: {} as never, fileKey: key })
      .returning();
    return { ...s, key, tailoredId: approved.id };
  }

  it("shows a user only their own resumes and postings", async () => {
    const a = await seed();
    const b = await seed();
    expect((await listResumeSources(t.db, a.user.id)).map((s) => s.id)).toEqual([BASE_SOURCE, a.tailoredId]);
    expect((await listPostingChoices(t.db, a.user.id)).map((c) => c.applicationId)).toEqual([a.app.id]);
    expect(await getPostingText(t.db, b.user.id, a.app.id)).toBeNull();
    expect(await getPostingText(t.db, a.user.id, a.app.id)).toBe("TypeScript role");
    expect(await loadResume(t.db, storage, b.user.id, a.tailoredId)).toEqual({ ok: false, reason: "not_found" });
    expect((await loadResume(t.db, storage, a.user.id, a.tailoredId)).ok).toBe(true);
    // A row pointing at another user's file is not read.
    await t.db.update(schema.candidateProfiles).set({ baseResumeKey: a.key }).where(eq(schema.candidateProfiles.id, b.profile.id));
    expect(await loadResume(t.db, storage, b.user.id, BASE_SOURCE)).toEqual({ ok: false, reason: "not_found" });
  });

  it("leaves out drafts and reports a missing or unreadable file", async () => {
    const a = await seed();
    await t.db.update(schema.tailoredResumes).set({ status: "DRAFT" }).where(eq(schema.tailoredResumes.id, a.tailoredId));
    expect(await loadResume(t.db, storage, a.user.id, a.tailoredId)).toEqual({ ok: false, reason: "not_found" });
    await storage.put(a.key, new TextEncoder().encode("%PDF-nonsense"));
    expect(await loadResume(t.db, storage, a.user.id, BASE_SOURCE)).toEqual({ ok: false, reason: "unreadable" });
    await storage.delete(a.key);
    expect(await loadResume(t.db, storage, a.user.id, BASE_SOURCE)).toEqual({ ok: false, reason: "missing_file" });
  });
});
