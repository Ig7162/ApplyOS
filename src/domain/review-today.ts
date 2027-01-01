/** What /review shows first: one row per move, and the jobs to do next. Pure. */
import type { Ending } from "./ending";
import { deckBannerText, type Deck } from "./question-deck";
import type { TurnCounts } from "./turn";

export type TodayRowId = "ready" | "questions" | "signin" | "rest";

export interface TodayRow {
  id: TodayRowId;
  count: number;
  title: string;
  hint: string;
}

/**
 * Rows with nothing in them are left out. "Everything else" holds what no other row covers: filled but not checked,
 * needs an answer, and `others` (running, queued, unfinished and the like).
 */
export function todayRows(t: TurnCounts, deck: Pick<Deck, "questions" | "finishable" | "waitingJobs">, others = 0, signInHint = ""): TodayRow[] {
  const rows: TodayRow[] = [
    { id: "ready", count: t.ready, title: `${t.ready} ${t.ready === 1 ? "application" : "applications"} ready to submit`, hint: "Filled and checked." },
    { id: "questions", count: deck.questions, title: deckBannerText(deck), hint: "Answer once, reused where it matches." },
    { id: "signin", count: t.signIn, title: `${t.signIn} ${t.signIn === 1 ? "application needs" : "applications need"} a sign-in or check`, hint: signInHint ? `${signInHint}.` : "Only you can do these." },
    { id: "rest", count: t.check + t.answer + others, title: "Everything else", hint: "" },
  ];
  return rows.filter((r) => r.count > 0);
}

/** Ready ones first, then the newest saved. What cannot be done here is never offered. */
export function nextUp<T extends { ending: Ending | null; since: Date }>(items: readonly T[], n = 4): T[] {
  return items
    .filter((i) => i.ending !== null && i.ending !== "CANT")
    .sort((a, b) => Number(b.ending === "READY") - Number(a.ending === "READY") || b.since.getTime() - a.since.getTime())
    .slice(0, n);
}
