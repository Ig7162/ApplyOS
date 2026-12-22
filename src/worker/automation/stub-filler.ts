import { detectCaptcha } from "./detect";
import { gotoWithRetry } from "./navigation";
import type { FormFiller, StepResult } from "./types";

/**
 * Just enough automation to prove the loop against docker/fixtures: fill a form, hand off at a CAPTCHA,
 * resume, stop at the review page for a human to press Submit. Real ATS adapters come later.
 */
export const stubFiller: FormFiller = {
  matches: () => true,

  async *run({ page, jobUrl, signal, profile, log }): AsyncGenerator<StepResult> {
    await gotoWithRetry(page, jobUrl, { signal, log });
    for (let step = 0; step < 20; step++) {
      signal.throwIfAborted();
      await page.waitForLoadState("domcontentloaded");

      if (page.url().includes("/submitted")) {
        yield { kind: "SUBMITTED" };
        return;
      }
      if (await detectCaptcha(page)) {
        yield { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: async (p) => !(await detectCaptcha(p)) };
        continue;
      }
      if ((await page.locator("[data-applyos-review]").count()) > 0) {
        yield {
          kind: "NEEDS_HUMAN",
          reason: "FINAL_REVIEW",
          isResolved: async (p) => p.url().includes("/submitted"),
        };
        continue;
      }
      if ((await page.locator("[data-applyos-form]").count()) > 0) {
        await page.locator('input[name="fullName"]').fill(profile.fullName);
        await page.locator('input[name="email"]').fill(profile.email);
        await page.locator("[data-applyos-next]").click();
        yield { kind: "CONTINUE" };
        continue;
      }
      throw new Error(`stub filler: unrecognized page ${page.url()}`);
    }
    throw new Error("stub filler: too many steps");
  },
};
