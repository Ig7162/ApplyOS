/** Pure: the parts a Workday date widget is filled with. A part the value does not hold is absent, never guessed. */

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
