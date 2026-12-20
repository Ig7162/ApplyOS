/** Small pure text helpers shared by the job matching rules. */

const ENTITY: Readonly<Record<string, string>> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: "...",
};

function decodeEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : " ";
    }
    return ENTITY[body.toLowerCase()] ?? whole;
  });
}

/**
 * HTML to plain text for experience matching. Greenhouse sends its HTML entity-escaped, so entities are decoded
 * first, then tags are removed, then entities again (for text that was escaped inside the markup).
 */
export function htmlToText(html: string): string {
  const once = decodeEntities(html);
  const noTags = once
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, " ")
    .replace(/<\s*(br|\/p|\/li|\/div|\/h[1-6]|\/tr)\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  return decodeEntities(noTags).replace(/[ \t\f\v]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Case-insensitive whole-word (or whole-phrase) test: "sr" matches "Sr. Engineer" but not "Israel". */
export function hasWord(text: string, phrase: string): boolean {
  const words = phrase.trim().toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length === 0) return false;
  const re = new RegExp(`(^|[^a-z0-9])${words.map(escapeRe).join("[^a-z0-9]+")}([^a-z0-9]|$)`, "i");
  return re.test(text);
}
