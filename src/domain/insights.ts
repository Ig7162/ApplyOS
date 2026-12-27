/** Small pure helpers for /insights. */
import type { ShareableSummary } from "./analytics";
import { weekStart } from "./analytics";

export interface Week {
  weekStart: string;
  started: number;
  submitted: number;
}

/** The last `count` weeks ending with `now`'s, with the weeks that had nothing filled in. */
export function recentWeeks(weekly: readonly Week[], now: Date, count = 12): Week[] {
  const known = new Map(weekly.map((w) => [w.weekStart, w]));
  const monday = Date.parse(`${weekStart(now)}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) => {
    const key = new Date(monday - (count - 1 - i) * 7 * 86_400_000).toISOString().slice(0, 10);
    return known.get(key) ?? { weekStart: key, started: 0, submitted: 0 };
  });
}

/** "2026-12-21" -> "Dec 21". */
export const shortDay = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** The text the Copy button puts on the clipboard: only what the summary holds. */
export function shareText(s: ShareableSummary): string {
  const lines = [
    "My job search with ApplyOS",
    `Applications started: ${s.applications}`,
    `Submitted: ${s.submitted}`,
    s.medianMinutes === null ? "" : `Median time per run: ${s.medianMinutes} min`,
    s.fieldsAutoPct === null ? "" : `Fields filled without me: ${s.fieldsAutoPct}%`,
    `Estimated time saved: ${s.hoursSavedEstimate} hours`,
    s.companies && s.companies.length > 0 ? `Submitted to: ${s.companies.join(", ")}` : "",
    s.estimateNote,
  ];
  return lines.filter(Boolean).join("\n");
}
