import { importedContactSchema, MAX_CONTACTS, type ImportedContact } from "./contacts";

/** Parses the Connections.csv that LinkedIn lets a member download about their own network. Pure. */

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
export const MAX_CSV_ROWS = MAX_CONTACTS;
/** The header follows a short "Notes:" preamble; it is not searched for beyond this. */
const HEADER_SEARCH_ROWS = 20;

export class CsvImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CsvImportError";
  }
}

/** RFC 4180 style: quoted fields may hold commas, doubled quotes and newlines. A quote mid-field is literal. */
export function parseCsv(text: string, maxRecords = Number.MAX_SAFE_INTEGER): string[][] {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  const endRecord = () => {
    record.push(field);
    if (record.length > 1 || record[0] !== "") records.push(record);
    record = [];
    field = "";
  };
  for (let i = 0; i < src.length && records.length < maxRecords; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (src[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRecord();
    } else field += ch;
  }
  if ((field !== "" || record.length > 0) && records.length < maxRecords) endRecord();
  return records;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "07 Mar 2024" (LinkedIn's format) or ISO, as YYYY-MM-DD; null when unreadable. */
export function parseConnectedOn(value: string): string | null {
  const v = value.trim();
  const named = /^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*[ -](\d{4})$/.exec(v);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const [y, m, d] = named
    ? [Number(named[3]), MONTHS.indexOf(named[2].toLowerCase()) + 1, Number(named[1])]
    : iso
      ? [Number(iso[1]), Number(iso[2]), Number(iso[3])]
      : [0, 0, 0];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || m < 1 || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

export interface ConnectionsImport {
  contacts: ImportedContact[];
  skipped: number;
}

export function parseConnectionsCsv(text: string): ConnectionsImport {
  const records = parseCsv(text, HEADER_SEARCH_ROWS + MAX_CSV_ROWS + 1);
  const norm = (h: string) => h.trim().toLowerCase();
  const headerAt = records
    .slice(0, HEADER_SEARCH_ROWS)
    .findIndex((r) => r.map(norm).includes("first name") && r.map(norm).includes("last name"));
  if (headerAt < 0) throw new CsvImportError("This does not look like LinkedIn's Connections.csv (no First Name / Last Name header).");
  const rows = records.slice(headerAt + 1);
  if (rows.length > MAX_CSV_ROWS) throw new CsvImportError(`The file has more than ${MAX_CSV_ROWS.toLocaleString("en-US")} rows.`);

  const header = records[headerAt].map(norm);
  const contacts: ImportedContact[] = [];
  let skipped = 0;
  for (const row of rows) {
    const cell = (name: string) => row[header.indexOf(name)] ?? "";
    const parsed = importedContactSchema.safeParse({
      firstName: cell("first name"),
      lastName: cell("last name"),
      company: cell("company"),
      title: cell("position"),
      profileUrl: cell("url"),
      email: cell("email address"),
      connectedOn: parseConnectedOn(cell("connected on")),
    });
    if (parsed.success) contacts.push(parsed.data);
    else skipped++;
  }
  return { contacts, skipped };
}
