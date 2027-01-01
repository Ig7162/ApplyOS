/** A one-event calendar file (RFC 5545), and reading a time typed in the user's zone. Pure. */

export type CalendarEvent = { uid: string; title: string } & ({ start: Date } | { day: string });

const HOUR_MS = 60 * 60_000;

/** "2027-01-05T14:30" as that wall-clock time in `timeZone`, or null. */
export function zonedToUtc(local: string, timeZone: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  if (new Date(wall).toISOString().slice(0, 16) !== local) return null;
  const format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const offsetAt = (at: number) => {
    const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!) - at;
  };
  // Twice: the offset at the first guess can be the other side of a clock change.
  return new Date(wall - offsetAt(wall - offsetAt(wall)));
}

const stamp = (at: Date) => `${at.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
const date = (day: string, plus = 0) => new Date(Date.parse(`${day}T00:00:00Z`) + plus * 24 * HOUR_MS).toISOString().slice(0, 10).replaceAll("-", "");
const escape = (text: string) => text.replace(/\\/g, "\\\\").replace(/[;,]/g, "\\$&").replace(/\r\n|\r|\n/g, "\\n").replace(/[\u0000-\u001f\u007f]/g, " ");

/** Lines are at most 75 bytes; a continuation starts with a space. Characters are never split. */
function fold(line: string): string {
  const out = [""];
  let size = 0;
  for (const ch of line) {
    const bytes = new TextEncoder().encode(ch).length;
    if (size + bytes > 75) {
      out.push(" ");
      size = 1;
    }
    out[out.length - 1] += ch;
    size += bytes;
  }
  return out.join("\r\n");
}

export function calendarFile(event: CalendarEvent, now = new Date()): string {
  const when =
    "start" in event
      ? [`DTSTART:${stamp(event.start)}`, `DTEND:${stamp(new Date(event.start.getTime() + HOUR_MS))}`]
      : [`DTSTART;VALUE=DATE:${date(event.day)}`, `DTEND;VALUE=DATE:${date(event.day, 1)}`];
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ApplyOS//EN", "BEGIN:VEVENT",
    `UID:${event.uid}@applyos`, `DTSTAMP:${stamp(now)}`, ...when, `SUMMARY:${escape(event.title)}`,
    "END:VEVENT", "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}
