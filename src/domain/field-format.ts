/**
 * Pure: how a value the filler wrote is compared with what the form holds now, and how a saved value is rewritten when
 * the site says it is in the wrong shape. A reformat never adds information: it only rearranges or drops characters
 * (plus "https://" on a web address), and returns null when it would have to guess.
 */

export interface DateParts {
  year: string;
  month?: string;
  day?: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const two = (v: string | number): string => String(v).padStart(2, "0");

/** YYYY, YYYY-MM, YYYY-MM-DD, MM/YYYY, MM/DD/YYYY or "January 4, 2027". Null for anything else. */
export function parseDateValue(value: string): DateParts | null {
  const v = value.trim();
  let m: RegExpExecArray | null;
  let parts: DateParts | null = null;
  if ((m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(v))) parts = { year: m[1] ?? "", month: m[2], day: m[3] };
  else if ((m = /^(\d{1,2})\/(?:(\d{1,2})\/)?(\d{4})$/.exec(v))) parts = { year: m[3] ?? "", month: m[1], day: m[2] };
  else if ((m = /^([a-z]+) (\d{1,2}), (\d{4})$/i.exec(v))) {
    const month = MONTHS.indexOf((m[1] ?? "").toLowerCase()) + 1;
    parts = month > 0 ? { year: m[3] ?? "", month: String(month), day: m[2] } : null;
  }
  if (!parts) return null;
  const inRange = (x: string | undefined, max: number) => x === undefined || (Number(x) >= 1 && Number(x) <= max);
  if (!inRange(parts.month, 12) || !inRange(parts.day, 31)) return null;
  return { year: parts.year, ...(parts.month ? { month: two(parts.month) } : {}), ...(parts.day ? { day: two(parts.day) } : {}) };
}

const DATE_PATTERN = /\b(mm|dd|yyyy)\s*([/.-])\s*(mm|dd|yyyy)(?:\s*\2\s*(yyyy|mm|dd))?\b/i;

/** The "MM/DD/YYYY"-style pattern named in a placeholder or message; null when there is none. */
export function datePattern(text: string): string | null {
  const m = DATE_PATTERN.exec(text);
  if (!m) return null;
  const parts = [m[1], m[3], m[4]].filter((p): p is string => p !== undefined).map((p) => p.toUpperCase());
  return new Set(parts).size === parts.length && parts.includes("YYYY") ? parts.join(m[2] ?? "/") : null;
}

/** The date written in `pattern`; null when the value lacks a part the pattern asks for (a day is never guessed). */
export function formatDate(value: string, pattern: string): string | null {
  const d = parseDateValue(value);
  if (!d) return null;
  if ((pattern.includes("MM") && !d.month) || (pattern.includes("DD") && !d.day)) return null;
  return pattern.replace("YYYY", d.year).replace("MM", d.month ?? "").replace("DD", d.day ?? "");
}

const squash = (v: string): string => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const PHONE_SHAPE = /^\+?[\d\s().-]+$/;

/** Does the form still hold what was written, allowing for the site's own formatting? */
export function sameValue(wanted: string, held: string): boolean {
  const a = wanted.trim();
  const b = held.trim();
  if (a === b) return true;
  const x = parseDateValue(a);
  const y = parseDateValue(b);
  if (x && y) return x.year === y.year && x.month === y.month && x.day === y.day;
  if (/^-?[\d,]*\.?\d+$/.test(a) && /^-?[\d,]*\.?\d+$/.test(b)) return Number(a.replace(/,/g, "")) === Number(b.replace(/,/g, ""));
  if (PHONE_SHAPE.test(a) && PHONE_SHAPE.test(b)) {
    const p = a.replace(/\D/g, "").slice(-10);
    return p.length >= 7 && b.replace(/\D/g, "").endsWith(p);
  }
  return squash(a) !== "" && squash(a) === squash(b);
}

export interface FormatContext {
  kind: string;
  label: string;
  /** The site's validation message about this field. */
  message: string;
  placeholder?: string | undefined;
}

/** The value in the shape the message asks for; null when the message is no format complaint we know. */
export function reformatValue(value: string, ctx: FormatContext): string | null {
  const v = value.trim();
  const message = ctx.message.toLowerCase();
  const label = ctx.label.toLowerCase();
  const changed = (next: string | null) => (next !== null && next !== v && next !== "" ? next : null);

  if (parseDateValue(v)?.month) {
    const pattern = datePattern(ctx.message) ?? (/date|format/.test(message) ? datePattern(ctx.placeholder ?? "") : null);
    if (pattern) return changed(formatDate(v, pattern));
  }
  if ((ctx.kind === "url" || /url|link|website|profile/.test(label) || /\burl\b|https?:|web ?address/.test(message)) && /https?|url|link|web ?address|valid/.test(message)) {
    if (!/^[a-z][a-z0-9+.-]*:/i.test(v) && /^[^\s/@]+\.[a-z]{2,}(\/\S*)?$/i.test(v)) return `https://${v}`;
  }
  if (/\b(zip|postal)\b/.test(`${label} ${message}`)) {
    const nine = /^(\d{5})[- ]?\d{4}$/.exec(v);
    if (nine && /5[- ]?digit|zip|postal/.test(message)) return nine[1] ?? null;
  }
  if ((ctx.kind === "tel" || /\b(phone|mobile|telephone)\b/.test(label)) && /digit|format|valid|number|phone/.test(message) && !/\bis required\b/.test(message) && PHONE_SHAPE.test(v)) {
    const digits = v.replace(/\D/g, "");
    const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
    return changed(national.length === 10 ? national : null);
  }
  if (/numbers? only|only numbers?|digits only|only digits|numeric|must be (a |an )?(whole )?(number|integer)|enter (a |an )?(valid )?(whole )?number/.test(message)) {
    const numbers = v.match(/\d[\d,]*(\.\d+)?/g) ?? [];
    const [only] = numbers;
    // A range, a "k" or a sign would change what the number means.
    if (numbers.length !== 1 || !only || /\d\s*[km]\b|-\s*\d/i.test(v)) return null;
    const plain = only.replace(/,/g, "");
    if (/whole|integer/.test(message) && plain.includes(".")) return null;
    return changed(plain);
  }
  return null;
}
