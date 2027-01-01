export const JOB_VIEWS = ["fresh", "all", "startups", "saved"] as const;
export type JobView = (typeof JOB_VIEWS)[number];

/** The tab the URL asks for; with none, Fresh, unless nothing is fresh. */
export function jobView(asked: unknown, freshCount: number): JobView {
  const chosen = JOB_VIEWS.find((v) => v === asked);
  return chosen ?? (freshCount > 0 ? "fresh" : "all");
}
