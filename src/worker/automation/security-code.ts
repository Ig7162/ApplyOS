/** Read-only: is Greenhouse asking for its emailed security code? Only the boxes' presence is read, never a value. */
import { installNameShim } from "./greenhouse-filler";
import { installDom, readShadowText, type DomWindow } from "./generic/dom";
import type { PageLike } from "./types";
import { steadyRead } from "./steady-read";

/** In-page, self-contained. */
export function hasSecurityCodeBoxes(text: string): boolean {
  const dom = (window as DomWindow).__applyosDom;
  const inputs = (dom ? dom.all("input") : Array.from(document.querySelectorAll("input"))).filter((el) => {
    const style = window.getComputedStyle(el);
    return (el as HTMLInputElement).type !== "hidden" && style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
  }) as HTMLInputElement[];
  if (inputs.some((el) => /^security-input-/i.test(el.id) || el.closest("#email-verification, .email-verification"))) return true;
  const single = inputs.filter((el) => el.maxLength === 1).length;
  return single >= 6 && single <= 8 && /security code/i.test(`${document.body?.innerText ?? ""}\n${text}`);
}

export const isGreenhousePage = (url: string): boolean => URL.canParse(url) && /(^|\.)greenhouse\.io$/i.test(new URL(url).hostname);

/** False for any other site, and when the page cannot be read. */
export async function securityCodeShowing(page: PageLike, ats?: string): Promise<boolean> {
  try {
    if (ats !== "greenhouse" && !isGreenhousePage(page.url())) return false;
    return await steadyRead(page, async () => {
      await page.evaluate(installNameShim, undefined);
      await page.evaluate(installDom, undefined);
      const shadow = await page.evaluate(readShadowText, undefined);
      return (await page.evaluate(hasSecurityCodeBoxes, typeof shadow === "string" ? shadow : "")) === true;
    });
  } catch {
    return false;
  }
}
