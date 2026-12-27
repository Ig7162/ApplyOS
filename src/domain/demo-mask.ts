/**
 * Demo mode: replaces the user's personal data in what is about to be SHOWN, for recording and screen sharing. Pure.
 *
 * Display only. Never call this on anything that is stored, queued, sent to a model or typed into a form, and never
 * prefill an editable control with a masked value: saving it would overwrite the real one.
 *
 * It knows the user's own values (`DemoIdentity`) and also replaces anything shaped like an email, a phone number, a
 * street address or a LinkedIn profile, so a value it was not told about does not slip through.
 */

export const DEMO = {
  name: "Alex Rivera",
  first: "Alex",
  last: "Rivera",
  email: "alex@example.com",
  maskedEmail: "a***@example.com",
  contactEmail: "contact@example.com",
  phone: "(555) 010-0199",
  maskedPhone: "***0199",
  city: "Raleigh",
  region: "NC",
  place: "Raleigh, NC",
  school: "State University",
  employer: "Acme Corp",
  handle: "alexrivera",
  linkedin: "https://example.com/in/alex-rivera",
  github: "https://example.com/alex-rivera",
  website: "https://example.com/portfolio",
} as const;

export interface DemoIdentity {
  names: string[];
  emails: string[];
  phones: string[];
  cities: string[];
  /** As stored: "NC" or "North Carolina". */
  regions: string[];
  postalCodes: string[];
  links: string[];
  schools: string[];
  employers: string[];
}

export interface DemoOptions {
  hideSchool: boolean;
  hideEmployers: boolean;
}

export interface Person {
  firstName: string;
  lastName: string;
}

export interface Masker {
  readonly options: DemoOptions;
  text(value: string): string;
  /** A value shown under a question's label. "" = remove it. */
  field(label: string, value: string): string;
  /** A copy of a view model with every string masked. */
  deep<T>(value: T): T;
  /** The same masker, also turning these other people into initials + "Contact". */
  withPeople(people: readonly Person[]): Masker;
}

export const emptyIdentity = (): DemoIdentity => ({ names: [], emails: [], phones: [], cities: [], regions: [], postalCodes: [], links: [], schools: [], employers: [] });

/** "Jordan Smith" -> "JS Contact". */
export function contactName(name: string): string {
  const initials = name.trim().split(/\s+/).map((w) => w.match(/[\p{L}]/u)?.[0]?.toUpperCase() ?? "").join("");
  return initials ? `${initials} Contact` : "Contact";
}

export function demoLink(url: string): string {
  const lower = url.toLowerCase();
  if (/(^|\/\/|\.)linkedin\.com\b/.test(lower)) return DEMO.linkedin;
  if (/(^|\/\/|\.)github\.(com|io)\b/.test(lower)) return DEMO.github;
  return DEMO.website;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const unique = (list: readonly string[]) => [...new Set(list.map((s) => s.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
/** Not inside a longer word. "_" counts as a break, so "Jane_Doe_Resume.pdf" is caught. */
const word = (body: string, flags = "giu") => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, flags);
const flexible = (term: string) => term.split(/\s+/).map(escapeRe).join("\\s+");
const bareUrl = (url: string) => url.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** Already half hidden by a report or the ATS mirror: "j***@gmail.com". */
const HIDDEN_EMAIL_RE = /[A-Za-z0-9]?\*{3}@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const HIDDEN_PHONE_RE = /\*{3}(?:-\*{3}-)?\d{4}(?!\d)/g;
/** Separators required, so ids and counts made of digits are left alone. */
const PHONE_RE = /(?<![\w/-])(?:\+?\d{1,2}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}(?![\w-])/g;
const STREET_RE = /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?(?:[A-Z][\w.'-]*\s+){1,4}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Dr|Lane|Ln|Boulevard|Blvd|Court|Ct|Way|Place|Pl|Circle|Cir|Terrace)\b\.?(?:,?\s*(?:Apt|Apartment|Unit|Suite|Ste|#)\.?\s*[\w-]+)?/g;
const LINKEDIN_RE = /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?(?:www\.)?linkedin\.com\/in\/[^\s|,;)"'<>]+/gi;

const US_STATES: Readonly<Record<string, string>> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", FL: "Florida", GA: "Georgia",
  HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland",
  MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania",
  RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington",
  WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming", DC: "District of Columbia",
};

function stateForms(region: string): string[] {
  const code = region.trim().toUpperCase();
  if (US_STATES[code]) return [code, US_STATES[code]];
  const match = Object.entries(US_STATES).find(([, name]) => name.toLowerCase() === region.trim().toLowerCase());
  return match ? [match[0], match[1]] : [region.trim()].filter(Boolean);
}

/** The short names a school goes by: "University of North Carolina Wilmington" is also "UNC Wilmington" and "UNCW". */
export function schoolForms(school: string): string[] {
  const name = school.trim();
  const unc = /^(?:the\s+)?(?:university of north carolina|unc)(?:\s+at|\s*[-–,])?\s*(wilmington|chapel hill|charlotte|greensboro|asheville|pembroke)$/i.exec(name);
  if (unc) {
    const campus = unc[1]!;
    return [name, `University of North Carolina ${campus}`, `University of North Carolina at ${campus}`, `UNC ${campus}`, `UNC${campus[0]!.toUpperCase()}`];
  }
  const acronym = name.split(/\s+/).filter((w) => /^[A-Z]/.test(w)).map((w) => w[0]).join("");
  return acronym.length >= 4 ? [name, acronym] : [name];
}

const companyForms = (company: string) => [company, company.replace(/[,\s]+(?:inc|llc|ltd|corp|co)\.?$/i, "")];

/** Strings under these keys are machine values: changing one would break a link, a lookup or a comparison. */
const OPAQUE_KEY_RE = /^(?:id|key|kind|status|outcome|code|state|href|labelKey)$|(?:Id|Key)$/;
const OPAQUE_VALUE_RE = /^(?:\/.*|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d{2}(?:-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?)?|[A-Z0-9]+(?:_[A-Z0-9]+)+)$/i;

export function createMasker(identity: DemoIdentity, options: DemoOptions, people: readonly Person[] = []): Masker {
  const fullNames = unique(identity.names);
  const nameParts = unique(fullNames.flatMap((n) => n.split(/\s+/))).filter((p) => p.replace(/\P{L}/gu, "").length >= 2);
  const first = new Set(fullNames.map((n) => n.split(/\s+/)[0]!.toLowerCase()));
  const emails = unique(identity.emails);
  const links = unique(identity.links.map(bareUrl));
  /** Account names in the user's links and email addresses ("jdoe42"). */
  const handles = unique([
    ...emails.map((e) => e.split("@")[0]!),
    ...links.flatMap((l) => {
      const [host = "", ...path] = l.split("/");
      if (/(^|\.)linkedin\.com$/i.test(host)) return path[0] === "in" && path[1] ? [path[1]] : [];
      if (/(^|\.)github\.com$/i.test(host)) return path[0] ? [path[0]] : [];
      const pages = /^([^.]+)\.github\.io$/i.exec(host);
      return pages ? [pages[1]!] : [];
    }),
  ]).filter((h) => h.length >= 4 && !nameParts.some((p) => p.toLowerCase() === h.toLowerCase()));

  const schools = unique(identity.schools.flatMap(schoolForms));
  const employers = unique(identity.employers.flatMap(companyForms));
  const cities = unique(identity.cities);
  const regions = unique(identity.regions.flatMap(stateForms));
  const postalCodes = unique(identity.postalCodes).filter((p) => p.length >= 4);
  const phones = unique(identity.phones.map((p) => p.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""))).filter((p) => p.length >= 7);

  /** Every replacement is parked behind a marker until the end, so nothing is replaced twice. */
  function run(input: string, linksOnly: boolean): string {
    const held: string[] = [];
    const hold = (value: string) => `\u0000${held.push(value) - 1}\u0000`;
    let out = input;
    const sub = (re: RegExp, to: string | ((match: string) => string)) => {
      out = out.replace(re, (match: string) => hold(typeof to === "string" ? to : to(match)));
    };

    for (const link of links) sub(new RegExp(`(?:https?://)?(?:www\\.)?${escapeRe(link)}(?![\\w-])(?:/[^\\s|,;)"'<>]*)?`, "gi"), demoLink(link));
    sub(LINKEDIN_RE, DEMO.linkedin);
    for (const email of emails) sub(new RegExp(escapeRe(email), "gi"), DEMO.email);
    sub(EMAIL_RE, (m) => (/@example\.com$/i.test(m) ? m : DEMO.contactEmail));
    sub(HIDDEN_EMAIL_RE, DEMO.maskedEmail);
    for (const handle of handles) sub(word(escapeRe(handle)), DEMO.handle);
    if (linksOnly) return restore(out, held);

    // Schools and employers come before names and places: "UNC Wilmington" must not become "UNC Raleigh".
    for (const school of schools) sub(word(flexible(school)), options.hideSchool ? DEMO.school : (m) => m);
    for (const employer of employers) sub(word(flexible(employer)), options.hideEmployers ? DEMO.employer : (m) => m);

    for (const digits of phones) sub(new RegExp(`(?<![\\w])(?:\\+?1[\\s.-]*)?\\(?${digits.split("").join("[\\s().-]*")}(?![\\d])`, "g"), DEMO.phone);
    sub(PHONE_RE, DEMO.phone);
    sub(HIDDEN_PHONE_RE, DEMO.maskedPhone);

    for (const person of people) {
      const full = `${person.firstName} ${person.lastName}`.trim();
      if (!full) continue;
      const alias = contactName(full);
      for (const term of unique([full, person.firstName, person.lastName]).filter((t) => t.length >= 2 && !nameParts.some((p) => p.toLowerCase() === t.toLowerCase()))) {
        sub(word(flexible(term)), alias);
      }
    }

    for (const name of fullNames) {
      const parts = name.split(/\s+/).map(escapeRe);
      sub(word(parts.join("[\\s._-]+")), DEMO.name);
      if (parts.length > 1) {
        sub(word(`${parts[0]}[\\s._-]+${parts.at(-1)}`), DEMO.name);
        sub(word(`${parts.at(-1)},\\s*${parts[0]}`), DEMO.name);
        sub(word(`${parts[0]}${parts.at(-1)}`), DEMO.handle);
      }
    }
    for (const part of nameParts) sub(word(escapeRe(part)), first.has(part.toLowerCase()) ? DEMO.first : DEMO.last);

    sub(STREET_RE, "");
    for (const city of cities) {
      if (regions.length > 0) sub(word(`${flexible(city)},?\\s+(?:${regions.map(flexible).join("|")})(?:\\s+\\d{5}(?:-\\d{4})?)?`), DEMO.place);
      sub(word(flexible(city)), DEMO.city);
    }
    for (const code of postalCodes) sub(word(`${escapeRe(code)}(?:-\\d{4})?`), "");
    return restore(out, held);
  }

  function restore(value: string, held: readonly string[]): string {
    let out = value;
    // A held value can itself hold a marker (a school inside an already replaced link), so unwrap until none is left.
    while (/\u0000\d+\u0000/.test(out)) out = out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => held[Number(i)] ?? "");
    return out;
  }

  function text(value: string): string {
    if (!value) return value;
    // A whole web address: only personal parts of it change, so a job link still opens.
    const url = /^https?:\/\/\S+$/i.test(value);
    const out = run(value, url);
    if (out === value) return value;
    // Tidy what removing an address leaves behind.
    return out.replace(/[ \t]{2,}/g, " ").replace(/\s+,/g, ",").replace(/,(?:\s*,)+/g, ",").replace(/^[\s,]+|[\s,]+$/g, "");
  }

  function field(label: string, value: string): string {
    const l = label.toLowerCase().replace(/[*:?]+/g, " ").replace(/\s+/g, " ").trim();
    if (!value) return value;
    if (/e-?mail/.test(l)) return value.includes("@") ? DEMO.email : text(value);
    if (/\b(street|county|zip|postal)\b|address line|^(home |mailing |current |street )?address\b/.test(l)) return "";
    if (/\b(phone|mobile|telephone|cell)\b/.test(l) && value.replace(/\D/g, "").length >= 4) return value.includes("***") ? DEMO.maskedPhone : DEMO.phone;
    if (/linkedin/.test(l) && /linkedin\.com|^https?:/i.test(value)) return DEMO.linkedin;
    if (/github/.test(l) && /github\.|^https?:/i.test(value)) return DEMO.github;
    if (/\b(website|portfolio|personal (site|url|page))\b/.test(l) && /^(https?:\/\/)?[\w-]+(\.[\w-]+)+/i.test(value)) return DEMO.website;
    if (/^(legal |preferred )?(first|given) name|^preferred name/.test(l)) return DEMO.first;
    if (/^(legal |preferred )?(last|family) name|^surname/.test(l)) return DEMO.last;
    if (/^(your |full |legal |full legal )?name$|^(full|legal) name\b|signature/.test(l)) return DEMO.name;
    if (/^(current )?(city|location)\b|location \(city\)|city of residence|where (are you|do you) (currently )?(located|live|based|reside)|current (city|location)/.test(l) && !/^(yes|no)$/i.test(value)) {
      return DEMO.place;
    }
    if (options.hideSchool && /\b(school|university|college)\b/.test(l) && !/^(yes|no)$/i.test(value)) return DEMO.school;
    if (options.hideEmployers && /(current|most recent|previous) (company|employer)/.test(l) && !/^(yes|no)$/i.test(value)) return DEMO.employer;
    return text(value);
  }

  function walk(value: unknown, key: string): unknown {
    if (typeof value === "string") return OPAQUE_KEY_RE.test(key) || OPAQUE_VALUE_RE.test(value) ? value : text(value);
    if (Array.isArray(value)) return value.map((v) => walk(v, key));
    if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, walk(v, "")]));
    if (value instanceof Set) return new Set([...value].map((v) => walk(v, key)));
    if (value === null || typeof value !== "object") return value;
    const proto = Object.getPrototypeOf(value) as unknown;
    // Dates, byte arrays and class instances are passed through.
    if (proto !== Object.prototype && proto !== null) return value;
    const source = value as Record<string, unknown>;
    const out = Object.fromEntries(Object.entries(source).map(([k, v]) => [k, walk(v, k)]));
    // An answer under a question (a report entry): what the question asks decides what replaces it.
    if (typeof source.label === "string" && typeof source.value === "string") {
      const masked = field(source.label, source.value);
      if (masked) out.value = masked;
      else delete out.value;
    }
    return out;
  }

  return {
    options,
    text,
    field,
    deep: <T>(value: T) => walk(value, "") as T,
    withPeople: (more) => createMasker(identity, options, [...people, ...more]),
  };
}
