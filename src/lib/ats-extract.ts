/**
 * Text extraction for the ATS mirror: PDF with pdf.js, DOCX by reading its XML. Local only (no network, no services).
 * The result is personal data: never log it, and never put file contents into an error message.
 */
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import type { DocxParagraph, ExtractedResume, PageText, TextItem } from "@/domain/ats-mirror";

const MAX_PAGES = 6;
const MAX_ITEMS_PER_PAGE = 8000;
const MAX_XML_BYTES = 8 * 1024 * 1024;

const empty = (kind: "pdf" | "docx", fileBytes: number): ExtractedResume => ({
  kind,
  fileBytes,
  pageCount: 0,
  pages: [],
  paragraphs: [],
  links: [],
  missingFonts: 0,
  images: 0,
  headerFooter: [],
  tables: 0,
  textBoxes: 0,
  declaredColumns: 1,
  truncated: false,
});

export async function extractPdf(bytes: Uint8Array): Promise<ExtractedResume> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    // pdf.js takes ownership of the buffer it is given.
    data: new Uint8Array(bytes),
    standardFontDataUrl: `${path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts")}/`,
    useSystemFonts: false,
    disableFontFace: true,
    stopAtErrors: false,
    verbosity: 0,
  });
  try {
    const doc = await task.promise;
    const out = empty("pdf", bytes.byteLength);
    out.pageCount = doc.numPages;
    out.truncated = doc.numPages > MAX_PAGES;
    const imageOps = new Set<number>([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject]);
    const missing = new Set<string>();
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const page = await doc.getPage(n);
      const [x0, y0, x1, y1] = page.view;
      // Fonts are only available after the operator list has been built.
      const ops = await page.getOperatorList();
      // Unnormalised, so ligatures stay visible as such.
      const content = await page.getTextContent({ disableNormalization: true });
      const items: TextItem[] = [];
      for (const item of content.items) {
        if (!("str" in item) || item.str === "") continue;
        if (items.length >= MAX_ITEMS_PER_PAGE) {
          out.truncated = true;
          break;
        }
        const [a, b, , , x, y] = item.transform as number[];
        items.push({ text: item.str, x: x - x0, y: y - y0, width: item.width, size: item.height || Math.hypot(a, b) });
        if (page.commonObjs.has(item.fontName) && (page.commonObjs.get(item.fontName) as { missingFile?: boolean }).missingFile) missing.add(item.fontName);
      }
      const images = ops.fnArray.filter((fn) => imageOps.has(fn)).length;
      out.pages.push({ width: x1 - x0, height: y1 - y0, items, images } satisfies PageText);
      for (const note of await page.getAnnotations()) {
        const url = (note as { url?: unknown }).url;
        if (typeof url === "string") out.links.push(url);
      }
    }
    out.missingFonts = missing.size;
    return out;
  } finally {
    await task.destroy();
  }
}

// ---------- DOCX ----------

/** The named entries of a zip file, read through its central directory, with a cap on what each may inflate to. */
export function readZip(bytes: Uint8Array, wanted: (name: string) => boolean): Map<string, string> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("Not a zip file");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map<string, string>();
  for (let i = 0; i < count && i < 2000; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error("Damaged zip file");
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (!wanted(name) || out.size >= 12) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method !== 0 && method !== 8) continue;
    const plain = method === 0 ? data : inflateRawSync(data, { maxOutputLength: MAX_XML_BYTES });
    out.set(name, plain.toString("utf8"));
  }
  return out;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s: string): string =>
  s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, code: string) => {
    if (code[0] !== "#") return ENTITIES[code] ?? all;
    const point = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : all;
  });

function paragraphs(xml: string): DocxParagraph[] {
  return (xml.match(/<w:p(?: [^>]*)?(?<!\/)>[\s\S]*?<\/w:p>/g) ?? []).map((p) => {
    let text = "";
    for (const m of p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:(tab|br)(?: [^>]*)?\/>|<w:sym [^>]*w:char="([0-9A-Fa-f]{4})"[^>]*\/>/g)) {
      // A tab definition inside paragraph properties also reads as <w:tab .../>, but carries a position.
      if (m[1] !== undefined) text += decode(m[1]);
      else if (m[3]) text += String.fromCharCode(parseInt(m[3], 16));
      else if (!/w:pos=/.test(m[0])) text += "\t";
    }
    return { text, bullet: /<w:numPr[\s/>]|<w:pStyle w:val="ListBullet/.test(p), heading: /<w:pStyle w:val="(Heading|Title)[^"]*"/i.test(p) };
  });
}

export function extractDocx(bytes: Uint8Array): ExtractedResume {
  const files = readZip(bytes, (n) => n === "word/document.xml" || /^word\/(header|footer)\d*\.xml$/.test(n));
  const main = files.get("word/document.xml");
  if (!main) throw new Error("Not a Word document");
  const out = empty("docx", bytes.byteLength);
  out.pageCount = 1;
  // Fallback copies repeat the text box content.
  let body = main.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "");
  out.textBoxes = (body.match(/<w:txbxContent>/g) ?? []).length;
  body = body.replace(/<w:txbxContent>[\s\S]*?<\/w:txbxContent>/g, "");
  out.tables = (body.match(/<w:tbl>/g) ?? []).length;
  out.images = (body.match(/<pic:pic[ >]|<v:imagedata /g) ?? []).length;
  out.declaredColumns = Math.max(1, ...[...body.matchAll(/<w:cols [^>]*w:num="(\d+)"/g)].map((m) => Number(m[1])));
  out.paragraphs = paragraphs(body).slice(0, 2000);
  out.headerFooter = [...files]
    .filter(([name]) => name !== "word/document.xml")
    .flatMap(([, xml]) => paragraphs(xml).map((p) => p.text.trim()))
    .filter((t) => t !== "" && !/^(page )?\d+$/i.test(t));
  return out;
}
