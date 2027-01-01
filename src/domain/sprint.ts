/**
 * "I have 10 minutes": the quickest wins first, each a screen that already exists. Pure. Nothing here answers or sends
 * anything: a step is done only when what it points at is no longer waiting.
 */
export const SPRINT_MINUTES = 10;
/** One step of questions: more would be the whole ten minutes. */
export const SPRINT_CARDS = 4;

const COST = { question: 1, ready: 2, closing: 3 } as const;

export interface SprintCard {
  id: string;
  finishes: number;
  jobs: number;
}

export interface SprintJob {
  applicationId: string;
  company: string;
  role: string;
  closingSoon: boolean;
  urgency: number | null;
  /** When it started waiting, in ms. */
  since: number;
}

export interface SprintSources {
  cards: SprintCard[];
  ready: SprintJob[];
  /** Other waiting jobs whose posting is likely to close soon. */
  closing: Array<SprintJob & { ending: "CHECK" | "ANSWER" | "SIGN_IN" }>;
}

export interface SprintStep {
  id: string;
  kind: "questions" | "ready" | "closing";
  title: string;
  detail: string;
  href: string;
  minutes: number;
  /** Card ids or application ids: the step is done when none of them is still open. */
  refs: string[];
}

const WHY = { CHECK: "needs a check", ANSWER: "needs an answer", SIGN_IN: "needs a sign-in or check" } as const;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const sooner = (a: SprintJob, b: SprintJob) =>
  Number(b.closingSoon) - Number(a.closingSoon) || (b.urgency ?? 0) - (a.urgency ?? 0) || a.since - b.since || a.applicationId.localeCompare(b.applicationId);

export function buildSprint(s: SprintSources, budget = SPRINT_MINUTES): SprintStep[] {
  const steps: SprintStep[] = [];
  let left = budget;
  const cards = [...s.cards].sort((a, b) => b.finishes - a.finishes || b.jobs - a.jobs).slice(0, SPRINT_CARDS);
  if (cards.length > 0) {
    const minutes = cards.length * COST.question;
    const finishes = cards.reduce((n, c) => n + c.finishes, 0);
    left -= minutes;
    steps.push({
      id: "questions", kind: "questions", minutes, refs: cards.map((c) => c.id),
      title: `Answer ${plural(cards.length, "question", "questions")}`,
      detail: finishes > 0 ? `Finishes ${plural(finishes, "job", "jobs")}` : "Each one moves a job on",
      href: `/review/questions?only=${cards.map((c) => c.id).join(",")}`,
    });
  }
  const taken = new Set<string>();
  const add = (kind: "ready" | "closing", job: SprintJob, detail: string, href: string) => {
    if (taken.has(job.applicationId) || COST[kind] > left) return;
    taken.add(job.applicationId);
    left -= COST[kind];
    steps.push({
      id: `${kind}:${job.applicationId}`, kind, minutes: COST[kind], refs: [job.applicationId],
      title: `${kind === "ready" ? "Submit" : "Open"} ${job.company}`,
      detail: [job.role, detail, job.closingSoon ? "closing soon" : ""].filter(Boolean).join(" · "),
      href,
    });
  };
  for (const job of [...s.ready].sort(sooner)) add("ready", job, "", `/applications/${job.applicationId}/ready`);
  for (const job of [...s.closing].sort(sooner)) add("closing", job, WHY[job.ending], `/applications/${job.applicationId}/live`);
  return steps;
}

export interface SprintLive {
  cards: readonly string[];
  apps: readonly string[];
}

export interface SprintProgress {
  /** Null = the ten minutes are over. */
  current: number | null;
  done: number;
  /** Passed over and still waiting. */
  left: number;
  /** Ids of the steps that are done. */
  finished: string[];
}

export function sprintProgress(steps: readonly SprintStep[], live: SprintLive, passed: readonly string[]): SprintProgress {
  const out: SprintProgress = { current: null, done: 0, left: 0, finished: [] };
  steps.forEach((step, i) => {
    const open = step.kind === "questions" ? live.cards : live.apps;
    if (!step.refs.some((r) => open.includes(r))) {
      out.done += 1;
      out.finished.push(step.id);
    } else if (passed.includes(step.id)) out.left += 1;
    else if (out.current === null) out.current = i;
  });
  return out;
}
