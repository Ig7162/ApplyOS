import { isBlockFrame, isBlockPageText, SITE_BLOCKED_MESSAGE } from "@/domain/block-page";
import type { PageLike, StepResult } from "./types";
import { steadyRead } from "./steady-read";

/** In-page, read-only: the text of a page with no form, "" when it is too long to be a block page. Self-contained. */
export function readBlockText(): string {
  if (document.querySelector('input:not([type=hidden]), select, textarea')) return "";
  const text = (document.body?.innerText || "").replace(/\s+/g, " ").trim();
  return text.length > 1500 ? "" : text;
}

export async function isSiteBlocked(page: PageLike, iframes: readonly string[] = []): Promise<boolean> {
  return steadyRead(page, async () => {
    if (iframes.some(isBlockFrame)) return true;
    const text = await page.evaluate(readBlockText, undefined);
    return typeof text === "string" && isBlockPageText(text);
  });
}

/** Never resolves by itself: nothing here can change the site's answer. */
export const siteBlockedStep = (): Extract<StepResult, { kind: "NEEDS_HUMAN" }> => ({
  kind: "NEEDS_HUMAN",
  reason: "UNKNOWN_FIELD",
  code: "SITE_BLOCKED",
  detail: SITE_BLOCKED_MESSAGE,
  isResolved: async () => false,
});
