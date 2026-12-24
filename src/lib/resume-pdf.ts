import { PDFDocument, PDFString, rgb, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import type { SourceResume } from "@/domain/resume-facts";
import type { TailoredResume } from "@/domain/resume-tailor";

/**
 * The layout of the Overleaf "SWE Resume Template" (Jake's-resume style, the one the user's own resume uses): centred
 * name and contact line, then Education, Experience, Projects and Technical Skills under ruled headings. Single column
 * of real text in the standard Times family, so characters outside WinAnsi are dropped (accented Latin letters are kept).
 * The template has no summary section, so `summary` is not printed. No location (the candidate's or a job's) is printed.
 *
 * `layoutResume` decides where everything goes; `renderResumePdf` only draws it.
 */

export const PAGE = { width: 612, height: 792, margin: 36 } as const;
const RIGHT = PAGE.width - PAGE.margin;
/** Body size in points. The smaller one is used only when it is what keeps the resume on one page. */
const BODY_SIZES = [10, 9.5] as const;
const NAME_SIZE = 20;
const CONTACT_SIZE = 9;
const HEADING_SIZE = 12;
const LEADING = 1.18;
const BULLET_X = PAGE.margin + 7;
const BULLET_TEXT_X = PAGE.margin + 16;

export type ResumeFont = "regular" | "bold" | "italic";
export interface LaidText {
  page: number;
  x: number;
  y: number;
  width: number;
  text: string;
  font: ResumeFont;
  size: number;
  link?: string;
}
export interface LaidRule {
  page: number;
  x1: number;
  x2: number;
  y: number;
}
export interface ResumeLayout {
  texts: LaidText[];
  rules: LaidRule[];
  pages: number;
  bodySize: number;
}

type Run = { text: string; font: ResumeFont; size: number; link?: string };
type Fonts = Record<ResumeFont, PDFFont>;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "December 2026", with "Expected" until that month is over. */
function graduation(endDate: string | undefined, now: Date): string {
  if (!endDate) return "";
  const [year, month] = endDate.split("-");
  const label = `${MONTHS[Number(month) - 1] ?? ""} ${year}`.trim();
  const current = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return endDate >= current ? `Expected ${label}` : label;
}

function degreeLine(e: TailoredResume["education"][number]): string {
  const degree = [e.degree, e.field].filter(Boolean).join(" in ");
  if (!e.gpa) return degree;
  // Only a plain number on a 4-point scale gets "/ 4.00"; anything else is printed as the user wrote it.
  const plain = /^\d(\.\d{1,2})?$/.test(e.gpa.trim()) && Number(e.gpa) <= 4;
  const gpa = plain ? `GPA: ${Number(e.gpa).toFixed(2)} / 4.00` : `GPA: ${e.gpa}`;
  return degree ? `${degree} (${gpa})` : gpa;
}

const SKILL_LABELS: [string, RegExp][] = [
  ["Languages", /^(programming |coding )?languages$/i],
  ["Technologies", /^(technologies|tools|frameworks|libraries|platforms|databases|developer tools|(frameworks|libraries|tools|technologies) (and|&) (tools|libraries|frameworks|technologies|platforms))$/i],
  ["Concepts", /^((core |cs )?concepts|practices|methodologies)$/i],
];

/** Common group names folded into the template's three labels (in that order); other groups keep their own name. */
export function templateSkills(skills: TailoredResume["skills"]): { label: string; keywords: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const s of skills) {
    const name = s.name.trim();
    const label = SKILL_LABELS.find(([, re]) => re.test(name))?.[0] ?? name;
    groups.set(label, [...new Set([...(groups.get(label) ?? []), ...s.keywords])]);
  }
  const order = SKILL_LABELS.map(([label]) => label);
  const rank = (label: string) => (order.indexOf(label) + 1 || order.length + 1);
  return [...groups].map(([label, keywords]) => ({ label, keywords })).sort((a, b) => rank(a.label) - rank(b.label));
}

function contactItems(basics: SourceResume["basics"]): { text: string; link?: string }[] {
  const links = basics.links.flatMap(({ url }) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return [];
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return [];
    const host = parsed.hostname.replace(/^www\./, "");
    const path = parsed.pathname.split("/").filter(Boolean);
    const bare = `${host}${parsed.pathname}`.replace(/\/$/, "");
    const linkedin = (host === "linkedin.com" || host.endsWith(".linkedin.com")) && path[0] === "in" && path[1];
    const text = linkedin ? `linkedin.com/in/${path[1]}` : host === "github.com" && path[0] ? `github.com/${path[0]}` : bare;
    const order = linkedin ? 0 : host === "github.com" ? 1 : 2;
    return [{ text, link: parsed.href, order }];
  });
  return [
    ...(basics.phone ? [{ text: basics.phone }] : []),
    { text: basics.email, link: `mailto:${basics.email}` },
    ...links.sort((a, b) => a.order - b.order).map(({ text, link }) => ({ text, link })),
  ];
}

function layout(tailored: TailoredResume, basics: SourceResume["basics"], fonts: Fonts, body: number, now: Date): ResumeLayout {
  const supported = new Set(fonts.regular.getCharacterSet());
  const safe = (v: string) => Array.from(v.replace(/→/g, "->").replace(/\s+/g, " ")).filter((c) => supported.has(c.codePointAt(0) ?? 0)).join("");
  // Summed per character: pdf-lib's string width includes kerning, which drawText does not apply.
  const widthOf = (text: string, font: ResumeFont, size: number) => Array.from(text).reduce((w, c) => w + fonts[font].widthOfTextAtSize(c, size), 0);

  const texts: LaidText[] = [];
  const rules: LaidRule[] = [];
  let page = 0;
  let y = PAGE.height - PAGE.margin;

  const need = (height: number) => {
    if (y - height >= PAGE.margin) return;
    page += 1;
    y = PAGE.height - PAGE.margin;
  };

  /** Breaks styled runs into lines no wider than `width`; adjacent words in one style stay one piece of text. */
  const wrap = (runs: Run[], width: number): Run[][] => {
    const words: { run: Run; word: string; space: boolean }[] = [];
    let space = false;
    for (const run of runs) {
      for (const part of safe(run.text).split(/( )/)) {
        if (part === " ") space = true;
        else if (part) {
          words.push({ run, word: part, space });
          space = false;
        }
      }
    }
    const lines: Run[][] = [];
    let line: Run[] = [];
    let used = 0;
    const push = (run: Run, text: string) => {
      const last = line.at(-1);
      if (last && last.font === run.font && last.size === run.size && last.link === run.link) last.text += text;
      else line.push({ ...run, text });
      used += widthOf(text, run.font, run.size);
    };
    const flush = () => {
      if (line.length > 0) lines.push(line);
      line = [];
      used = 0;
    };
    for (const { run, word, space: spaced } of words) {
      const lead = line.length > 0 && spaced ? " " : "";
      if (line.length > 0 && used + widthOf(lead + word, run.font, run.size) > width) flush();
      let rest = line.length > 0 ? lead + word : word;
      // The space before a link belongs to the text ahead of it, so the clickable area is only the link.
      const before = line.at(-1);
      if (before && rest !== word && run.link && !before.link) {
        push(before, " ");
        rest = word;
      }
      // A single word wider than the line (a long URL) is cut.
      while (widthOf(rest, run.font, run.size) > width && rest.length > 1) {
        let n = rest.length - 1;
        while (n > 1 && widthOf(rest.slice(0, n), run.font, run.size) > width) n -= 1;
        push(run, rest.slice(0, n));
        rest = rest.slice(n);
        flush();
      }
      push(run, rest);
    }
    flush();
    return lines;
  };

  const place = (runs: Run[], x: number) => {
    for (const r of runs) {
      const width = widthOf(r.text, r.font, r.size);
      texts.push({ page, x, y, width, text: r.text, font: r.font, size: r.size, ...(r.link ? { link: r.link } : {}) });
      x += width;
    }
  };
  const advance = (size: number) => {
    need(size * LEADING);
    y -= size * LEADING;
  };
  /** One logical line: wrapped text on the left, `right` (if any) flush with the right margin on the first line. */
  const row = (left: Run[], right?: Run, x: number = PAGE.margin) => {
    const text = right ? safe(right.text).trim() : "";
    const rightWidth = right && text ? widthOf(text, right.font, right.size) : 0;
    const lines = wrap(left, RIGHT - x - (rightWidth ? rightWidth + 12 : 0));
    for (let i = 0; i < Math.max(lines.length, rightWidth ? 1 : 0); i++) {
      advance(Math.max(...(lines[i] ?? []).map((r) => r.size), i === 0 && right ? right.size : 0));
      place(lines[i] ?? [], x);
      if (i === 0 && right && rightWidth) place([{ ...right, text }], RIGHT - rightWidth);
    }
  };
  const run = (text: string, font: ResumeFont = "regular", size: number = body): Run => ({ text, font, size });
  const bullet = (runs: Run[]) => {
    wrap(runs, RIGHT - BULLET_TEXT_X).forEach((line, i) => {
      advance(body);
      if (i === 0) place([run("•")], BULLET_X);
      place(line, BULLET_TEXT_X);
    });
  };
  const centred = (runs: Run[]) => {
    for (const line of wrap(runs, RIGHT - PAGE.margin)) {
      advance(Math.max(...line.map((r) => r.size)));
      place(line, (PAGE.width - line.reduce((w, r) => w + widthOf(r.text, r.font, r.size), 0)) / 2);
    }
  };
  /** Small-caps look: initials at full size, the rest as smaller capitals. */
  const heading = (title: string) => {
    y -= 7;
    need(HEADING_SIZE * LEADING + 4 * body * LEADING); // never leave a heading alone at the foot of a page
    const runs = title.split(" ").flatMap((word, i) => [
      run(`${i > 0 ? " " : ""}${word.charAt(0)}`, "regular", HEADING_SIZE),
      run(word.slice(1).toUpperCase(), "regular", HEADING_SIZE * 0.8),
    ]);
    advance(HEADING_SIZE);
    place(runs, PAGE.margin);
    y -= 3.5;
    rules.push({ page, x1: PAGE.margin, x2: RIGHT, y });
    y -= 1.5;
  };
  /** Space between entries, and keeps an entry's header lines with its first bullet. */
  const entry = (index: number) => {
    if (index > 0) y -= 3;
    need(4 * body * LEADING);
  };

  centred([run(basics.fullName, "bold", NAME_SIZE)]);
  y -= 2;
  centred(
    contactItems(basics).flatMap((item, i) => [
      ...(i > 0 ? [run("  |  ", "regular", CONTACT_SIZE)] : []),
      { ...run(item.text, "regular", CONTACT_SIZE), ...(item.link ? { link: item.link } : {}) },
    ]),
  );

  if (tailored.education.length > 0) {
    heading("Education");
    tailored.education.forEach((e, i) => {
      entry(i);
      row([run(e.institution, "bold")], run(graduation(e.endDate, now)));
      const degree = degreeLine(e);
      if (degree) row([run(degree, "italic")]);
    });
  }
  if (tailored.experience.length > 0) {
    heading("Experience");
    tailored.experience.forEach((e, i) => {
      entry(i);
      row([run(e.company, "bold")], run(e.dates.replace(" - ", " – ")));
      row([run(e.title, "italic")]);
      for (const b of e.bullets) bullet([run(b.text)]);
    });
  }
  if (tailored.projects.length > 0) {
    heading("Projects");
    tailored.projects.forEach((p, i) => {
      entry(i);
      const tech = p.technologies ?? [];
      row([run(p.name, "bold"), ...(tech.length > 0 ? [run(" | "), run(tech.join(", "), "italic")] : [])]);
      for (const b of p.bullets) bullet([run(b.text)]);
    });
  }
  if (tailored.skills.length > 0) {
    heading("Technical Skills");
    for (const s of templateSkills(tailored.skills)) {
      row(s.keywords.length > 0 ? [run(`${s.label}: `, "bold"), run(s.keywords.join(", "))] : [run(s.label, "bold")]);
    }
  }
  return { texts, rules, pages: page + 1, bodySize: body };
}

async function prepare(tailored: TailoredResume, basics: SourceResume["basics"], now: Date) {
  const doc = await PDFDocument.create();
  const fonts: Fonts = {
    regular: await doc.embedFont(StandardFonts.TimesRoman),
    bold: await doc.embedFont(StandardFonts.TimesRomanBold),
    italic: await doc.embedFont(StandardFonts.TimesRomanItalic),
  };
  const [normal, tight] = BODY_SIZES.map((size) => layout(tailored, basics, fonts, size, now));
  return { doc, fonts, laid: normal.pages > 1 && tight.pages === 1 ? tight : normal };
}

/** Where every piece of text and every rule goes (PDF coordinates, origin bottom left). */
export async function layoutResume(tailored: TailoredResume, basics: SourceResume["basics"], now: Date = new Date()): Promise<ResumeLayout> {
  return (await prepare(tailored, basics, now)).laid;
}

function addLink(doc: PDFDocument, page: PDFPage, t: LaidText, url: string): void {
  const annotation = doc.context.obj({
    Type: "Annot",
    Subtype: "Link",
    Rect: [t.x, t.y - 2, t.x + t.width, t.y + t.size],
    Border: [0, 0, 0],
    A: { Type: "Action", S: "URI", URI: PDFString.of(url.replace(/[\\()]/g, "\\$&")) },
  });
  page.node.addAnnot(doc.context.register(annotation));
}

export async function renderResumePdf(tailored: TailoredResume, basics: SourceResume["basics"]): Promise<{ bytes: Uint8Array; pages: number }> {
  const { doc, fonts, laid } = await prepare(tailored, basics, new Date());
  doc.setTitle(`${basics.fullName} - Resume`);
  doc.setAuthor(basics.fullName);

  const pages = Array.from({ length: laid.pages }, () => doc.addPage([PAGE.width, PAGE.height]));
  for (const t of laid.texts) {
    pages[t.page].drawText(t.text, { x: t.x, y: t.y, size: t.size, font: fonts[t.font] });
    if (t.link) addLink(doc, pages[t.page], t, t.link);
  }
  for (const r of laid.rules) {
    pages[r.page].drawLine({ start: { x: r.x1, y: r.y }, end: { x: r.x2, y: r.y }, thickness: 0.5, color: rgb(0, 0, 0) });
  }
  return { bytes: await doc.save(), pages: doc.getPageCount() };
}

/**
 * A cover letter in the resume's style: the centred name, then the text. Phone, email and city only when the user ticked
 * it; never a street address. The first size that fits one page is used.
 */
export async function renderLetterPdf(text: string, basics: SourceResume["basics"], opts: { contact: boolean }): Promise<{ bytes: Uint8Array; pages: number }> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const supported = new Set(regular.getCharacterSet());
  const safe = (v: string) => Array.from(v.replace(/→/g, "->").replace(/[\t ]+/g, " ")).filter((c) => supported.has(c.codePointAt(0) ?? 0)).join("");
  const widthOf = (v: string, size: number, font: PDFFont = regular) => Array.from(v).reduce((w, c) => w + font.widthOfTextAtSize(c, size), 0);
  const margin = PAGE.margin * 2;
  const width = PAGE.width - margin * 2;

  const wrap = (paragraph: string, size: number): string[] => {
    const lines: string[] = [];
    let line = "";
    for (let word of safe(paragraph).split(" ")) {
      if (line && widthOf(`${line} ${word}`, size) > width) {
        lines.push(line);
        line = "";
      }
      while (widthOf(word, size) > width && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && widthOf(word.slice(0, n), size) > width) n -= 1;
        lines.push(word.slice(0, n));
        word = word.slice(n);
      }
      line = line ? `${line} ${word}` : word;
    }
    return [...lines, line];
  };

  const top = PAGE.height - PAGE.margin;
  const headerHeight = NAME_SIZE * LEADING + (opts.contact ? 16 : 0) + 20;
  const fits = (size: number) => text.split("\n").flatMap((p) => wrap(p, size)).length * size * 1.3 <= top - headerHeight - PAGE.margin;
  const size = [11, 10, 9].find(fits) ?? 9;

  let page = doc.addPage([PAGE.width, PAGE.height]);
  let y = top - NAME_SIZE;
  const centred = (v: string, s: number, font: PDFFont) => page.drawText(v, { x: (PAGE.width - widthOf(v, s, font)) / 2, y, size: s, font });
  centred(safe(basics.fullName), NAME_SIZE, bold);
  if (opts.contact) {
    const place = [basics.location.city, basics.location.region].filter(Boolean).join(", ");
    y -= 16;
    centred(safe([basics.phone, basics.email, place].filter(Boolean).join("  |  ")), CONTACT_SIZE, regular);
  }
  y -= 28;
  for (const line of text.split("\n").flatMap((p) => wrap(p, size))) {
    if (y < PAGE.margin) {
      page = doc.addPage([PAGE.width, PAGE.height]);
      y = top - size;
    }
    if (line) page.drawText(line, { x: margin, y, size, font: regular });
    y -= size * 1.3;
  }
  doc.setTitle(`${basics.fullName} - Cover Letter`);
  doc.setAuthor(basics.fullName);
  return { bytes: await doc.save(), pages: doc.getPageCount() };
}
