import type { FillerContext, FormFiller, StepResult } from "./types";

/**
 * Picks the first specific adapter that claims the URL, else the fallback. The composite itself matches everything
 * because the fallback does.
 */
export function createSelectFiller(specific: FormFiller[], fallback: FormFiller): FormFiller {
  const pick = (url: string): FormFiller => specific.find((f) => f.matches(url)) ?? fallback;
  return {
    matches: () => true,
    run: (ctx: FillerContext): AsyncGenerator<StepResult> => pick(ctx.jobUrl).run(ctx),
    recheck: async (page, jobUrl) => (await pick(jobUrl).recheck?.(page, jobUrl)) ?? [],
  };
}
