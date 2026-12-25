import { isSiteBlocked, siteBlockedStep } from "./site-blocked";
import type { FillerContext, FormFiller, StepResult } from "./types";

/** An adapter could not find (or read) its form, before touching anything. */
export class FormNotFoundError extends Error {
  override readonly name = "FormNotFoundError";
}

/** The adapter, falling back to the page-agnostic agent when its form is not there. Other errors pass through. */
export function withAgentFallback(adapter: FormFiller, agent: FormFiller): FormFiller {
  return {
    matches: (url) => adapter.matches(url),
    recheck: async (page, jobUrl) => {
      const fields = (await adapter.recheck?.(page, jobUrl)) ?? [];
      return fields.length > 0 ? fields : ((await agent.recheck?.(page, jobUrl)) ?? []);
    },
    async *run(ctx: FillerContext): AsyncGenerator<StepResult> {
      try {
        yield* adapter.run(ctx);
      } catch (e) {
        ctx.signal.throwIfAborted();
        if (!(e instanceof FormNotFoundError)) throw e;
        // A block page is not asked for again: the agent would load it a second time.
        if (await isSiteBlocked(ctx.page).catch(() => false)) {
          ctx.log?.("agent.site_blocked", { code: "SITE_BLOCKED" });
          for (;;) yield siteBlockedStep();
        }
        ctx.log?.("agent.fallback", { host: new URL(ctx.jobUrl).hostname });
        yield* agent.run(ctx);
      }
    },
  };
}

/** The same kind of handoff came round too often. With something already filled, the run is parked, not failed. */
export class HandoffCapError extends Error {
  override name = "HandoffCapError";
}
