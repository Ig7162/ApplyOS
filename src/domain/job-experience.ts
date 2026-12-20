/**
 * How many years of experience a posting asks for. Pure and conservative: it returns the LARGEST minimum it finds
 * (so "3+ years Java, 1+ year React" is 3), ignores "preferred / nice to have" mentions, and returns null when the
 * text asks for none.
 */

const WORD_NUMBER: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15,
};

const NUM = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen)";
const RANGE = `${NUM}(?:\\s*\\+)?(?:\\s*(?:-|–|—|to)\\s*${NUM}\\s*\\+?)?`;
const PATTERN = new RegExp(`\\b${RANGE}\\s*(?:\\+\\s*)?(?:years?|yrs?)\\b`, "gi");

const SOFT = /(preferred|nice to have|a plus|bonus|ideally|desired|is a plus|would be a plus)/i;
const NEEDS_EXPERIENCE = /(experience|experienced|background|hands[- ]on|proven|professional|industry|working)/i;

function toNumber(raw: string): number {
  const lower = raw.toLowerCase();
  return /^\d+$/.test(lower) ? Number.parseInt(lower, 10) : (WORD_NUMBER[lower] ?? 0);
}

export function extractMinYears(text: string): number | null {
  let best: number | null = null;
  for (const m of text.matchAll(PATTERN)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const after = text.slice(end, end + 70);
    const before = text.slice(Math.max(0, start - 50), start);
    // "founded 15 years ago", "10 years in business": not a requirement unless "experience" is close by.
    if (!NEEDS_EXPERIENCE.test(after) && !NEEDS_EXPERIENCE.test(before)) continue;
    if (/^\s*(ago|old|in business|of history)/i.test(after)) continue;
    // Soft mentions: "2+ years preferred", "bonus: 3 years".
    if (SOFT.test(after.slice(0, 45)) || /(preferred|nice to have|bonus)[^.\n]{0,20}$/i.test(before)) continue;
    const low = toNumber(m[1] ?? "");
    if (low <= 0 && /^0$/.test(m[1] ?? "")) {
      best = best ?? 0;
      continue;
    }
    if (low > 0) best = Math.max(best ?? 0, low);
  }
  return best;
}
