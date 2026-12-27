/**
 * "ATS mirror": an approximation of how a common resume parser reads a resume, and what it is likely to misread. Pure.
 * No company's real parser can be seen, so every result here is a heuristic. The input is personal data: never log it.
 */

export interface TextItem {
  text: string;
  /** PDF coordinates: origin bottom left, `y` is the baseline. */
  x: number;
  y: number;
  width: number;
  size: number;
}

export interface PageText {
  width: number;
  height: number;
  /** In the order the file stores them. */
  items: TextItem[];
  images: number;
}

export interface DocxParagraph {
  text: string;
  bullet: boolean;
  heading: boolean;
}

export interface ExtractedResume {
  kind: "pdf" | "docx";
  fileBytes: number;
  pageCount: number;
  /** PDF only. */
  pages: PageText[];
  /** DOCX only. */
  paragraphs: DocxParagraph[];
  /** Addresses behind clickable links, which a text-only parser does not see. */
  links: string[];
  missingFonts: number;
  images: number;
  /** DOCX page header and footer text. */
  headerFooter: string[];
  tables: number;
  textBoxes: number;
  declaredColumns: number;
  /** Only the first pages or characters were read. */
  truncated: boolean;
}

export interface Line {
  /** Page number from 0. */
  page: number;
  x: number;
  size: number;
  /** Pieces separated by a wide gap (or a tab). */
  segments: { text: string; x: number; right: number }[];
  text: string;
  bullet: boolean;
  heading: boolean;
}

// ---------- Reading order ----------

const BULLET_RE = /^\s*([•·●○▪■□◦‣⁃∙➢➤▶►✓✔❖\u2022\uf0a7\uf0b7\uf0d8*]|[-–](?=\s))\s*/;

const isSmallCapsNeighbour = (gap: number, size: number) => gap < size * 0.15;

/** Top to bottom, then left to right: what a simple position-based parser does, columns merged and all. */
export function pageLines(page: PageText, pageIndex: number): Line[] {
  const items = page.items.filter((i) => i.text.trim() !== "");
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: TextItem[][] = [];
  for (const item of sorted) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y - item.y) <= Math.max(2, Math.min(row[0].size, item.size) * 0.4)) row.push(item);
    else rows.push([item]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const segments: Line["segments"] = [];
    let previous: TextItem | null = null;
    for (const item of row) {
      const text = item.text.replace(/\s+/g, " ");
      const gap = previous ? item.x - (previous.x + previous.width) : 0;
      const current = segments.at(-1);
      if (!current || gap > Math.max(12, item.size * 1.6)) segments.push({ text: text.trimStart(), x: item.x, right: item.x + item.width });
      else {
        const space = isSmallCapsNeighbour(gap, item.size) || current.text.endsWith(" ") || text.startsWith(" ") ? "" : " ";
        current.text += space + text;
        current.right = Math.max(current.right, item.x + item.width);
      }
      previous = item;
    }
    for (const s of segments) s.text = s.text.trim();
    const text = segments.map((s) => s.text).join("   ");
    return { page: pageIndex, x: row[0].x, size: Math.max(...row.map((i) => i.size)), segments, text, bullet: BULLET_RE.test(text), heading: false };
  });
}

export function resumeLines(doc: ExtractedResume): Line[] {
  if (doc.kind === "pdf") return doc.pages.flatMap(pageLines);
  return doc.paragraphs.flatMap((p) => {
    const parts = p.text.split("\t").map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (parts.length === 0) return [];
    const text = `${p.bullet ? "• " : ""}${parts.join("   ")}`;
    return [{ page: 0, x: 0, size: p.heading ? 14 : 11, segments: parts.map((t) => ({ text: t, x: 0, right: 0 })), text, bullet: p.bullet || BULLET_RE.test(text), heading: p.heading }];
  });
}

/** True when left-aligned text repeatedly starts at a second position across the page: columns or a table. */
export function detectColumns(doc: ExtractedResume, lines: Line[] = resumeLines(doc)): boolean {
  return doc.pages.some((page, index) => {
    const starts: { x: number; right: number }[] = [];
    for (const line of lines.filter((l) => l.page === index)) {
      line.segments.forEach((s, i) => {
        // A later piece of a line, or a whole line that begins far to the right.
        if (i > 0 || s.x > page.width * 0.35) starts.push(s);
      });
    }
    return starts.some((seed) => {
      const group = starts.filter((s) => Math.abs(s.x - seed.x) <= 3);
      const rights = group.map((s) => s.right);
      // Right-aligned dates share a right edge instead; centred lines share neither.
      return group.length >= 4 && Math.max(...rights) - Math.min(...rights) > 25 && rights.filter((r) => Math.abs(r - Math.max(...rights)) < 3).length < group.length / 2;
    });
  });
}

/** How often the file's stored order jumps back up the page. Parsers that follow stored order read those jumps as written. */
export function storedOrderJumps(page: PageText): number {
  const items = page.items.filter((i) => i.text.trim() !== "");
  return items.reduce((n, item, i) => n + (i > 0 && item.y - items[i - 1].y > 40 ? 1 : 0), 0);
}

// ---------- Contact details and masking ----------

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?<![\d])(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
// Generic domains must be lowercase, so names such as "Socket.IO" or "ASP.NET/C#" are not taken for links.
const URL_RE = /(?<![@A-Za-z0-9.-])(?:https?:\/\/)?(?:www\.)?(?:(?:[Ll]inked[Ii]n|[Gg]it[Hh]ub|[Gg]it[Ll]ab)\.com\/[^\s|,;]+|[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:dev|io|me|app|xyz|tech|com|net|org)\/[^\s|,;]+|https?:\/\/[^\s|,;]+)/g;
const BARE_SITE_RE = /(?<![@A-Za-z0-9./-])(?:[a-z0-9-]+\.)+(?:dev|io|me|xyz|tech)(?![A-Za-z0-9./-])/g;
const STREET_RE = /\b\d{1,6}\s+(?:[A-Z][A-Za-z]*\s+){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Court|Ct|Boulevard|Blvd|Way)\b\.?/g;

export const maskEmail = (email: string): string => `${email.charAt(0)}***@${email.split("@")[1] ?? ""}`;
export const maskPhone = (phone: string): string => `***-***-${phone.replace(/\D/g, "").slice(-4)}`;

export function maskLink(link: string): string {
  const bare = link.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  const [host, ...path] = bare.split("/");
  if (path.length === 0) return host;
  const keep = path.length > 1 && path[0] === "in" ? ["in"] : [];
  const secret = path[keep.length] ?? "";
  return [host, ...keep, `${secret.charAt(0)}***`].join("/");
}

/** "Jordan Avery Smith" -> "Jordan A*** S***". */
export const maskName = (name: string): string =>
  name.split(/\s+/).map((word, i) => (i === 0 ? word : `${word.charAt(0)}***`)).join(" ");

export interface Contact {
  name: string | null;
  email: string | null;
  phone: string | null;
  links: string[];
}

function findName(lines: Line[]): string | null {
  const first = lines[0]?.segments[0]?.text.split("|")[0].trim();
  if (!first || /[@\d]|https?:|\.com/i.test(first) || classifyHeading(first)) return null;
  const words = first.split(/\s+/);
  return words.length >= 2 && words.length <= 5 && words.every((w) => /^[\p{L}][\p{L}.'’-]*$/u.test(w)) ? first : null;
}

/** Unmasked: mask before anything reaches the screen. */
export function findContact(lines: Line[]): Contact {
  const text = lines.map((l) => l.text).join("\n");
  const links = [...(text.match(URL_RE) ?? []), ...(text.match(BARE_SITE_RE) ?? [])].map((l) => l.replace(/[.)]+$/, ""));
  return { name: findName(lines), email: text.match(EMAIL_RE)?.[0] ?? null, phone: text.match(PHONE_RE)?.[0] ?? null, links: [...new Set(links)] };
}

export function maskText(text: string, name: string | null): string {
  let out = text.replace(EMAIL_RE, maskEmail).replace(URL_RE, maskLink).replace(PHONE_RE, maskPhone).replace(STREET_RE, "[street address]");
  if (name) out = out.split(name).join(maskName(name));
  return out;
}

// ---------- Headings ----------

export type SectionId = "education" | "experience" | "projects" | "skills" | "other";

const HEADINGS: Readonly<Record<SectionId, readonly string[]>> = {
  education: ["education", "education and training", "academic background", "academics"],
  experience: ["experience", "work experience", "professional experience", "relevant experience", "employment", "employment history", "work history", "internships", "internship experience", "engineering experience", "software experience"],
  projects: ["projects", "personal projects", "academic projects", "selected projects", "technical projects", "software projects", "key projects"],
  skills: ["skills", "technical skills", "core skills", "key skills", "core competencies", "technologies", "skills and technologies", "technical proficiencies", "programming skills", "tools and technologies"],
  other: ["summary", "professional summary", "objective", "profile", "about me", "certifications", "certificates", "licenses and certifications", "awards", "honors", "honors and awards", "achievements", "publications", "leadership", "leadership experience", "activities", "extracurricular activities", "involvement", "volunteer", "volunteering", "volunteer experience", "coursework", "relevant coursework", "interests", "languages", "references", "additional information"],
};

const LETTER_SPACED_RE = /^(?:\p{L} ){3,}\p{L}(?: {1,}(?:\p{L} )*\p{L})*$/u;

export const isLetterSpaced = (text: string): boolean => LETTER_SPACED_RE.test(text.trim());

export function classifyHeading(text: string): SectionId | null {
  const t = text.trim().replace(/[:：]+$/, "").replace(/&/g, "and").replace(/\s+/g, " ").toLowerCase();
  const found = (Object.keys(HEADINGS) as SectionId[]).find((id) => HEADINGS[id].includes(t));
  return found ?? null;
}

export interface Heading {
  line: number;
  text: string;
  /** null = a heading a parser would probably not recognise. */
  section: SectionId | null;
}

function bodySize(lines: Line[]): number {
  const sizes = lines.flatMap((l) => Array<number>(Math.ceil(l.text.length / 10)).fill(l.size)).sort((a, b) => a - b);
  return sizes[Math.floor(sizes.length / 2)] ?? 11;
}

export function findHeadings(lines: Line[]): Heading[] {
  const body = bodySize(lines);
  return lines.flatMap((line, i): Heading[] => {
    if (line.bullet || line.segments.length !== 1) return [];
    const text = line.text.trim();
    const section = classifyHeading(text);
    if (section) return [{ line: i, text, section }];
    if (i === 0 || text.length > 40 || text.split(/\s+/).length > 5 || /[\d@,.;|/()]/.test(text)) return [];
    const letters = text.replace(/[^\p{L}]/gu, "");
    const looksLikeOne = line.heading || line.size >= body * 1.12 || (letters.length >= 5 && text === text.toUpperCase());
    return looksLikeOne ? [{ line: i, text, section: null }] : [];
  });
}

// ---------- Dates ----------

const MONTH = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)(?![a-z])\\.?";
const DATE = `(?:${MONTH},?\\s*(?:\\d{4}|['’]\\d{2})|(?:19|20)\\d{2}-(?:0[1-9]|1[0-2])|(?:0?[1-9]|1[0-2])\\/(?:\\d{4}|\\d{2})|(?:Spring|Summer|Fall|Autumn|Winter)\\s+(?:19|20)\\d{2}|(?:19|20)\\d{2}|['’]\\d{2})(?!\\d)`;
const DASH = "\\s*(?:-{1,2}|–|—|\\bto\\b|\\buntil\\b)\\s*";
const NOW = "(?:Present|Current|Now|Ongoing)\\b";
const RANGE_RE = new RegExp(`(?<![A-Za-z0-9/.])(?:(${MONTH})${DASH}(?=${MONTH}\\s*\\d{4}))?(?:Expected\\s+)?(${DATE})(?:${DASH}(${DATE}|${NOW}))?`, "i");

export type DateQuality = "ok" | "season" | "year-only" | "short-year" | "shared-year";

export interface DateRange {
  raw: string;
  start: string;
  end: string | null;
  quality: DateQuality;
}

function quality(date: string): DateQuality {
  if (/^(spring|summer|fall|autumn|winter)/i.test(date)) return "season";
  if (/['’]\d{2}$/.test(date) || /^\d{1,2}\/\d{2}$/.test(date)) return "short-year";
  if (/^\d{4}$/.test(date)) return "year-only";
  return "ok";
}

export function findDateRange(text: string): DateRange | null {
  const m = RANGE_RE.exec(text);
  if (!m) return null;
  const [raw, sharedMonth, first, second] = m;
  const qualities = [first, second].filter((d): d is string => !!d && !new RegExp(`^${NOW}`, "i").test(d)).map(quality);
  return {
    raw,
    start: sharedMonth ?? first,
    end: sharedMonth ? first : (second ?? null),
    quality: sharedMonth ? "shared-year" : (qualities.find((q) => q !== "ok") ?? "ok"),
  };
}

// ---------- Entries ----------

export interface Role {
  company: string | null;
  title: string | null;
  /** True when no job-title word was found, so company and title were taken from their position. */
  guessed: boolean;
  dates: DateRange | null;
  /** A header that mentions a year or "present" but has no readable date. */
  unreadableDate: string | null;
  bullets: string[];
}

export interface Education {
  school: string | null;
  degree: string | null;
  dates: DateRange | null;
}

interface Block {
  header: Line[];
  bullets: { x: number; text: string }[];
}

/** Lines of one section, grouped into "header lines, then bullets" entries. */
/** `wraps`: the lines come from a page layout, where one bullet can run onto several of them. */
function blocks(lines: Line[], wraps: boolean): Block[] {
  const out: Block[] = [];
  let block: Block | null = null;
  for (const line of lines) {
    const dated = findDateRange(line.text) !== null;
    if (line.bullet) {
      block ??= { header: [], bullets: [] };
      if (!out.includes(block)) out.push(block);
      block.bullets.push({ x: line.x, text: line.text.replace(BULLET_RE, "") });
      continue;
    }
    const last = block?.bullets.at(-1);
    if (wraps && block && last && !dated && (line.x > last.x + 3 || /^\p{Ll}/u.test(line.text))) {
      last.text += ` ${line.text}`;
      continue;
    }
    const startsNew: boolean = !block || block.bullets.length > 0 || block.header.length >= 3 || (dated && block.header.some((h) => findDateRange(h.text) !== null));
    if (startsNew) {
      block = { header: [], bullets: [] };
      out.push(block);
    }
    block?.header.push(line);
  }
  return out;
}

const TITLE_RE = /\b(engineer|developer|intern(ship)?|analyst|manager|assistant|lead|designer|consultant|specialist|associate|tutor|technician|researcher|founder|instructor|administrator|architect|scientist|coordinator|programmer|server|cashier|barista|supervisor|director|mentor|fellow|representative|crew member|team member)\b/i;
const PLACE_RE = /^(remote|hybrid|on-?site|[A-Z][A-Za-z .'-]+,\s*(?:[A-Z]{2}|USA?|United States|Canada))$/i;

function toRole(block: Block): Role {
  const texts = block.header.flatMap((l) => l.segments.map((s) => s.text));
  const dates = texts.map(findDateRange).find((d) => d !== null) ?? null;
  const parts = texts
    .map((t) => (dates ? t.replace(dates.raw, "") : t))
    .flatMap((t) => t.split(/\s*[|•·]\s*|\s+[–—-]\s+|\s+at\s+|\s{2,}/))
    .flatMap((t) => (TITLE_RE.test(t) && !PLACE_RE.test(t) ? t.split(/,\s+(?!(?:Inc|LLC|Ltd)\b)/) : [t]))
    .map((t) => t.replace(/^[\s,()–—-]+|[\s,(–—-]+$/g, ""))
    .filter((t) => t !== "" && !PLACE_RE.test(t));
  const title = parts.find((p) => TITLE_RE.test(p)) ?? null;
  const rest = parts.filter((p) => p !== title);
  const unreadable = dates ? null : (texts.find((t) => /\b(19|20)\d{2}\b|\bpresent\b|\d{1,2}[./]\d{2,4}/i.test(t)) ?? null);
  return {
    company: rest[0] ?? null,
    title: title ?? rest[1] ?? null,
    guessed: title === null && rest.length > 1,
    dates,
    unreadableDate: unreadable,
    bullets: block.bullets.map((b) => b.text),
  };
}

const SCHOOL_RE = /\b(university|college|institute|school|academy|UNC[A-Z]*)\b/i;
const DEGREE_RE = /\b(bachelor|master|associate|doctor|ph\.?d|b\.?s\.?|b\.?a\.?|m\.?s\.?|m\.?b\.?a|a\.?a\.?s?|diploma|degree)(?![A-Za-z])/i;

function toEducation(lines: Line[]): Education[] {
  const out: Education[] = [];
  for (const line of lines) {
    if (line.bullet) continue;
    const dates = findDateRange(line.text);
    const text = (dates ? line.text.replace(dates.raw, "") : line.text).replace(/\bExpected\b/i, "").replace(/\s{2,}/g, " ").replace(/[\s,|–—-]+$/, "").trim();
    let entry = out.at(-1);
    if (SCHOOL_RE.test(text) && (!entry || entry.school)) {
      entry = { school: text, degree: null, dates };
      out.push(entry);
      continue;
    }
    if (!entry) {
      entry = { school: null, degree: null, dates: null };
      out.push(entry);
    }
    if (DEGREE_RE.test(text)) entry.degree ??= text;
    else if (SCHOOL_RE.test(text)) entry.school ??= text;
    entry.dates ??= dates;
  }
  return out.filter((e) => e.school || e.degree);
}

// ---------- Glyphs ----------

export type GlyphKind = "icon" | "replacement" | "ligature" | "arrow" | "symbol" | "invisible" | "spaced";

export interface Mark {
  start: number;
  end: number;
  kind: GlyphKind;
}

const GLYPHS: readonly [GlyphKind, RegExp][] = [
  ["icon", /[\ue000-\uf8ff]|\p{Extended_Pictographic}(?<![©®™])/gu],
  ["replacement", /\ufffd|\(cid:\d+\)|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g],
  ["ligature", /[\ufb00-\ufb06]/g],
  ["arrow", /[\u2190-\u21ff\u2794-\u27bf\u27f0-\u27ff]|->|=>/g],
  ["symbol", /[\u25a0-\u25ff\u2605\u2606\u2713-\u2718\u2756]/g],
  ["invisible", /[\u00ad\u200b-\u200f\u2060\ufeff]/g],
];

/** Problem spots in one line. A bullet character at the start of a line is normal and not flagged. */
export function glyphMarks(text: string): Mark[] {
  if (isLetterSpaced(text)) return [{ start: 0, end: text.length, kind: "spaced" }];
  const marker = BULLET_RE.exec(text)?.[0] ?? "";
  const skip = /^\s*[•·●○▪■□◦‣⁃∙*–-]/.test(marker) ? marker.length : 0;
  const marks: Mark[] = [];
  for (const [kind, re] of GLYPHS) {
    for (const m of text.matchAll(re)) {
      const start = m.index;
      if (start >= skip && !marks.some((x) => start < x.end && start + m[0].length > x.start)) marks.push({ start, end: start + m[0].length, kind });
    }
  }
  return marks.sort((a, b) => a.start - b.start);
}

export const GLYPH_LABELS: Readonly<Record<GlyphKind, string>> = {
  icon: "icon or emoji",
  replacement: "unreadable character",
  ligature: "joined letters (ligature)",
  arrow: "arrow",
  symbol: "decorative symbol",
  invisible: "invisible character",
  spaced: "letter-spaced text",
};

// ---------- Report ----------

export type CheckStatus = "pass" | "warn" | "fail" | "info";

export interface Check {
  id: string;
  status: CheckStatus;
  title: string;
  detail: string;
  fix?: string;
}

export interface SeenLine {
  /** Masked: safe to show. */
  text: string;
  marks: Mark[];
  heading: "known" | "unknown" | null;
}

export interface AtsReport {
  lines: SeenLine[];
  contact: { name: string | null; email: string | null; phone: string | null; links: string[] };
  headings: { text: string; section: SectionId | null }[];
  roles: Role[];
  projects: { name: string | null; bullets: number }[];
  education: Education[];
  checks: Check[];
}

const list = (items: string[], max = 4): string => `${items.slice(0, max).join(", ")}${items.length > max ? ` and ${items.length - max} more` : ""}`;

/** Too little text to be a resume. */
export const isScanned = (doc: ExtractedResume, lines: Line[] = resumeLines(doc)): boolean => lines.reduce((n, l) => n + l.text.replace(/\s/g, "").length, 0) < 100;

function repeatedAcrossPages(doc: ExtractedResume, lines: Line[]): number {
  if (doc.pages.length < 2) return 0;
  const seen = new Map<string, Set<number>>();
  for (const line of lines) {
    const key = line.text.replace(/\d+/g, "#");
    seen.set(key, (seen.get(key) ?? new Set()).add(line.page));
  }
  return [...seen.values()].filter((pages) => pages.size > 1).length;
}

export function analyzeResume(doc: ExtractedResume): AtsReport {
  const lines = resumeLines(doc);
  const contact = findContact(lines);
  const headings = findHeadings(lines);
  const mask = (s: string): string => maskText(s, contact.name);
  const maskOrNull = (s: string | null): string | null => (s === null ? null : mask(s));

  const sections = headings.map((h, i) => ({ ...h, body: lines.slice(h.line + 1, headings[i + 1]?.line ?? lines.length) }));
  const of = (id: SectionId) => sections.filter((s) => s.section === id).flatMap((s) => s.body);
  const roles = blocks(of("experience"), doc.kind === "pdf").map(toRole);
  const projects = blocks(of("projects"), doc.kind === "pdf").map((b) => ({ name: b.header[0]?.text.split(/\s*\|\s*|\s{3,}/)[0] ?? null, bullets: b.bullets.length }));
  const education = toEducation(of("education"));

  const seen: SeenLine[] = lines.map((line, i) => {
    const text = mask(line.text);
    const heading = headings.find((h) => h.line === i);
    return { text, marks: glyphMarks(text), heading: heading ? (heading.section ? "known" : "unknown") : null };
  });

  const checks: Check[] = [];
  const add = (id: string, status: CheckStatus, title: string, detail: string, fix?: string) => checks.push({ id, status, title, detail, ...(fix ? { fix } : {}) });
  const scanned = isScanned(doc, lines);
  const images = doc.images + doc.pages.reduce((n, p) => n + p.images, 0);

  if (scanned) {
    add("text", "fail", "No readable text", images > 0 ? "The file looks like a scan or a picture. A parser would see an almost empty resume." : "Almost no text could be read from this file.", "Export the resume from your editor as a PDF with selectable text. Do not scan it or save it as an image.");
  } else {
    add("text", "pass", "Text can be read", "The file has a real text layer.");
    if (images > 0) add("images", "warn", "Pictures in the file", `${images} image${images === 1 ? "" : "s"}. Any words inside a picture are invisible to a parser.`, "Keep every word as text; remove photos, logos and skill-bar graphics.");
  }

  const pages = doc.pageCount;
  const big = doc.fileBytes > 2 * 1024 * 1024;
  add("file", big || pages > 2 || doc.truncated ? "warn" : "pass", "File size and length", `${Math.max(1, Math.round(doc.fileBytes / 1024))} KB${doc.kind === "pdf" ? `, ${pages} page${pages === 1 ? "" : "s"}` : ", Word document"}.${doc.truncated ? " Only the first part was read." : ""}`, big ? "Some upload forms reject large files. Keep it under 2 MB." : pages > 2 ? "One or two pages is usual." : undefined);

  if (!scanned) {
    add("name", contact.name ? "pass" : "warn", "Name", contact.name ? "Found on the first line." : "The first line does not look like a name.", contact.name ? undefined : "Put your name alone on the first line, as ordinary text.");
    add("email", contact.email ? "pass" : "fail", "Email", contact.email ? "Found." : "No email address in the text.", contact.email ? undefined : "Write the address out in the body of the page, not behind an icon or the word \u201cEmail\u201d.");
    add("phone", contact.phone ? "pass" : "warn", "Phone", contact.phone ? "Found." : "No phone number found.", contact.phone ? undefined : "Write it as 555-555-5555, if you want to be called.");
    const visible = contact.links.join(" ").toLowerCase();
    const hidden = doc.links.filter((l) => /^https?:/i.test(l) && !visible.includes(l.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase()));
    if (hidden.length > 0) add("hidden-links", "warn", "Links hidden behind words", `A text-only parser sees the words, not the address: ${list(hidden.map(maskLink))}.`, "Show the address itself, for example github.com/yourname.");

    const unknown = headings.filter((h) => !h.section);
    if (unknown.length > 0) add("headings-unknown", "warn", "Headings a parser may not recognise", list(unknown.map((h) => `\u201c${mask(h.text)}\u201d`)), "Use plain names: Education, Experience, Projects, Technical Skills.");
    const missing = (["education", "experience", "skills"] as const).filter((id) => !headings.some((h) => h.section === id));
    if (missing.length > 0) add("headings-missing", missing.includes("experience") || missing.includes("education") ? "fail" : "warn", "Expected sections not found", `No heading recognised for: ${missing.join(", ")}.`, "Give each part its own line with a standard heading.");
    else add("headings", "pass", "Standard headings", "Education, Experience and Skills are all recognised.");

    if (roles.length > 0) {
      const label = (r: Role, i: number) => mask(r.company ?? r.title ?? `role ${i + 1}`);
      const noDates = roles.map((r, i) => (r.dates ? null : label(r, i))).filter((v): v is string => v !== null);
      const vague = roles.filter((r) => r.dates && r.dates.quality !== "ok").map((r) => `\u201c${mask(r.dates?.raw ?? "")}\u201d`);
      if (noDates.length > 0) add("dates", "fail", "Dates that could not be read", list(noDates), "Write each range as \u201cJun 2026 \u2013 Present\u201d or \u201c06/2026 \u2013 08/2026\u201d.");
      if (vague.length > 0) add("dates-vague", "warn", "Dates a parser may misread", `${list(vague)}: seasons, years alone and shortened years do not give a month, so your length of experience can come out wrong.`, "Use a month and a four-digit year for both ends.");
      if (noDates.length === 0 && vague.length === 0) add("dates", "pass", "Dates", "Every role has a readable month and year.");
      const incomplete = roles.map((r, i) => (r.company && r.title && !r.guessed ? null : label(r, i))).filter((v): v is string => v !== null);
      add("roles", incomplete.length > 0 ? "warn" : "pass", "Company and title", incomplete.length > 0 ? `Not clearly told apart for: ${list(incomplete)}. Check the table below.` : "Both were found for every role.", incomplete.length > 0 ? "Put the company and the job title on separate lines, and use a common job title." : undefined);
      const bare = roles.map((r, i) => (r.bullets.length === 0 ? label(r, i) : null)).filter((v): v is string => v !== null);
      add("bullets", bare.length > 0 ? "warn" : "pass", "Bullet points", bare.length > 0 ? `No bullets found under: ${list(bare)}.` : "Every role has bullets.", bare.length > 0 ? "Start each bullet with a plain \u2022 or - character." : undefined);
    } else if (headings.some((h) => h.section === "experience")) {
      add("roles", "fail", "No roles found", "There is an Experience heading, but no role could be read under it.");
    }

    const marks = seen.flatMap((l) => l.marks.map((m) => m.kind));
    const kinds = [...new Set(marks)];
    if (kinds.length > 0) {
      const serious = kinds.some((k) => k === "replacement" || k === "spaced");
      add("glyphs", serious ? "fail" : "warn", "Characters that may extract badly", `${marks.length} highlighted spot${marks.length === 1 ? "" : "s"}: ${kinds.map((k) => GLYPH_LABELS[k]).join(", ")}.`, "Replace them with plain words and punctuation (\u201cto\u201d instead of an arrow) and turn off ligatures and letter spacing.");
    } else add("glyphs", "pass", "Characters", "No unusual symbols found.");

    const columns = detectColumns(doc, lines) || doc.declaredColumns > 1;
    const jumps = doc.pages.some((p) => storedOrderJumps(p) >= 3);
    if (columns) add("columns", "warn", "Columns or a table", "Text from the two sides is likely to be read across and mixed together. Check the order in the text view.", "Use a single column. A date on the right of a heading line is fine.");
    else if (doc.tables > 0) add("columns", "warn", "Tables", "Some parsers read table cells out of order or skip them.", "Replace tables with ordinary lines.");
    else add("columns", "pass", "Single column", "No column or table problems detected.");
    if (jumps) add("order", "warn", "Stored text order differs from the page", "The file stores text in a different order than you see it (common with design tools). Some parsers follow the stored order.", "Export from a word processor or LaTeX instead.");
    if (doc.textBoxes > 0) add("textboxes", "fail", "Text boxes", "Text inside boxes is often skipped entirely, so it is left out of the view here.", "Move that text into ordinary paragraphs.");

    if (doc.headerFooter.length > 0) {
      const contactThere = doc.headerFooter.some((t) => new RegExp(EMAIL_RE.source).test(t) || new RegExp(PHONE_RE.source).test(t));
      add("header", contactThere ? "fail" : "warn", "Page header or footer", contactThere ? "Contact details are in the page header or footer, which many parsers skip." : "Some parsers skip page headers and footers.", "Move anything important into the body of the page.");
    } else if (repeatedAcrossPages(doc, lines) > 0) {
      add("header", "warn", "Repeated header or footer", "Lines repeated on each page can be read into the middle of a section.", "Remove running headers and footers.");
    }
  }

  if (doc.missingFonts > 0) add("fonts", "warn", "Fonts not embedded", `${doc.missingFonts} font${doc.missingFonts === 1 ? " is" : "s are"} not included in the file, so letters may come out wrong elsewhere.`, "Embed fonts when exporting.");
  if (!scanned && !lines.slice(0, 6).some((l) => /\b[A-Z][a-z]+,\s*[A-Z]{2}\b|\b\d{5}\b/.test(l.text))) {
    add("location", "info", "No location near the top", "Some parsers have a location field and will leave it empty. Intentionally omitted is fine.");
  }

  return {
    lines: seen,
    contact: {
      name: contact.name ? maskName(contact.name) : null,
      email: contact.email ? maskEmail(contact.email) : null,
      phone: contact.phone ? maskPhone(contact.phone) : null,
      links: contact.links.map(maskLink),
    },
    headings: headings.map((h) => ({ text: mask(h.text), section: h.section })),
    roles: roles.map((r) => ({
      ...r,
      company: maskOrNull(r.company),
      title: maskOrNull(r.title),
      unreadableDate: maskOrNull(r.unreadableDate),
      bullets: r.bullets.map(mask),
    })),
    projects: projects.map((p) => ({ ...p, name: maskOrNull(p.name) })),
    education: education.map((e) => ({ ...e, school: maskOrNull(e.school), degree: maskOrNull(e.degree) })),
    checks,
  };
}
