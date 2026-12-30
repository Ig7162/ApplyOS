/** Which saved forms offer "Looks good", and what comes after a Submit. Pure. */
import { preparedEnding } from "./ending";

type Saved = Parameters<typeof preparedEnding>[0];

/** Filled to its review with nothing left to answer, and really the application (never a lone email box). Its answers must also be stored (the caller checks the report). */
export function mayApprove(p: Saved): boolean {
  const { ending } = preparedEnding(p);
  return ending === "READY" || ending === "CHECK";
}

export interface NextInput {
  /** Forms open at their final review, oldest wait first. */
  open: readonly { id: string; company: string; ready: boolean }[];
  /** Saved forms that only need a look. */
  saved: number;
}

export interface NextUp {
  href: string;
  label: string;
}

/** Where the one button goes after an application was sent: the next open form, else the saved ones. Null = none left. */
export function nextUp({ open, saved }: NextInput): NextUp | null {
  const next = open.find((o) => o.ready) ?? open[0];
  const left = open.length + saved;
  if (next) return { href: `/applications/${next.id}/ready`, label: left > 1 ? `Next: ${next.company}, ${left} left` : `Next: ${next.company}, the last one` };
  if (saved > 0) return { href: "/review/batch", label: saved === 1 ? "Next: 1 saved form" : `Next: ${saved} saved forms` };
  return null;
}
