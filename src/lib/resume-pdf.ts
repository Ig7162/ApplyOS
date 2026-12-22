import { PDFDocument, rgb, StandardFonts, type PDFFont } from "pdf-lib";
import { formatMonth, type SourceResume } from "@/domain/resume-facts";
import type { TailoredResume } from "@/domain/resume-tailor";

/**
 * Single-column, ATS-friendly PDF: real text, standard headings, no tables, columns or images. Standard Helvetica, so
 * characters outside WinAnsi are dropped (accented Latin letters are kept).
 */

const WIDTH = 612;
const HEIGHT = 792;
const MARGIN = 48;

export async function renderResumePdf(tailored: TailoredResume, basics: SourceResume["basics"]): Promise<{ bytes: Uint8Array; pages: number }> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const supported = new Set(regular.getCharacterSet());
  const safe = (v: string) => Array.from(v.replace(/→/g, "->").replace(/\s+/g, " ")).filter((c) => supported.has(c.codePointAt(0) ?? 0)).join("").trim();

  doc.setTitle(`${basics.fullName} - Resume`);
  doc.setAuthor(basics.fullName);

  let page = doc.addPage([WIDTH, HEIGHT]);
  let y = HEIGHT - MARGIN;

  const wrap = (text: string, font: PDFFont, size: number, width: number): string[] => {
    const lines: string[] = [];
    let current = "";
    for (const word of text.split(" ")) {
      const next = current ? `${current} ${word}` : word;
      if (current && font.widthOfTextAtSize(next, size) > width) {
        lines.push(current);
        current = word;
      } else current = next;
    }
    return current ? [...lines, current] : lines;
  };
  const write = (raw: string, opts: { font?: PDFFont; size?: number; indent?: number; bullet?: boolean } = {}) => {
    const { font = regular, size = 10, indent = 0, bullet = false } = opts;
    wrap(safe(raw), font, size, WIDTH - 2 * MARGIN - indent).forEach((line, i) => {
      if (y - size < MARGIN) {
        page = doc.addPage([WIDTH, HEIGHT]);
        y = HEIGHT - MARGIN;
      }
      y -= size * 1.28;
      if (bullet && i === 0) page.drawText("•", { x: MARGIN + 2, y, size, font: regular });
      page.drawText(line, { x: MARGIN + indent, y, size, font });
    });
  };
  const heading = (title: string) => {
    y -= 8;
    write(title.toUpperCase(), { font: bold, size: 11 });
    y -= 3;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: WIDTH - MARGIN, y }, thickness: 0.6, color: rgb(0.3, 0.3, 0.3) });
  };

  write(basics.fullName, { font: bold, size: 18 });
  const place = [basics.location.city, basics.location.region].filter(Boolean).join(", ");
  write([basics.email, basics.phone, place, ...basics.links.map((l) => l.url)].filter(Boolean).join(" | "), { size: 9 });

  if (tailored.summary) {
    heading("Summary");
    write(tailored.summary);
  }
  if (tailored.skills.length > 0) {
    heading("Skills");
    for (const s of tailored.skills) write(s.keywords.length > 0 ? `${s.name}: ${s.keywords.join(", ")}` : s.name);
  }
  if (tailored.experience.length > 0) {
    heading("Experience");
    for (const e of tailored.experience) {
      write(`${e.title}, ${e.company}`, { font: bold });
      write(e.dates, { size: 9 });
      for (const b of e.bullets) write(b.text, { indent: 12, bullet: true });
      y -= 3;
    }
  }
  if (tailored.projects.length > 0) {
    heading("Projects");
    for (const p of tailored.projects) {
      write(p.name, { font: bold });
      for (const b of p.bullets) write(b.text, { indent: 12, bullet: true });
      y -= 3;
    }
  }
  if (tailored.education.length > 0) {
    heading("Education");
    for (const e of tailored.education) {
      write(e.institution, { font: bold });
      const dates = [e.startDate, e.endDate].flatMap((d) => (d ? [formatMonth(d)] : [])).join(" - ");
      write([[e.degree, e.field].filter(Boolean).join(", "), dates, e.gpa ? `GPA ${e.gpa}` : ""].filter(Boolean).join(" | "));
    }
  }
  return { bytes: await doc.save(), pages: doc.getPageCount() };
}
